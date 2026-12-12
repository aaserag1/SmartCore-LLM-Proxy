#!/usr/bin/env python3
"""Local Control Plane & Chat API server for SmartCore Studio."""

from __future__ import annotations

import argparse
import asyncio
import atexit
from contextlib import aclosing, asynccontextmanager
import logging
import os
from pathlib import Path
import re
import secrets
import sys
import threading
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from agent_protocol import ChatInputMessage  # noqa: E402
from browser_agent import (  # noqa: E402
    BrowserSessionManager,
    get_browser_media_dir,
    get_browser_profile_dir,
)
from web_bridge import WebBridgeManager, get_bridge_config_path  # noqa: E402
from workspace_agent import (  # noqa: E402
    WorkspaceManager,
    get_workspace_state_path,
)
from computer_agent import (  # noqa: E402
    ComputerUseManager,
    get_computer_state_path,
)
from chat_engine import ChatStore, stream_chat_completion  # noqa: E402
from check_config import ensure_env_file, load_env_file, read_config  # noqa: E402
from media_studio import (  # noqa: E402
    MediaStore,
    get_media_root,
)
from metrics_callback import SmartCoreMetricsLogger  # noqa: E402
from studio_bridge_routes import create_bridge_router  # noqa: E402
from studio_chat_routes import create_chat_router  # noqa: E402
from studio_browser_routes import create_browser_router  # noqa: E402
from studio_computer_routes import create_computer_router  # noqa: E402
from studio_media_routes import create_media_router  # noqa: E402
from studio_workspace_routes import create_workspace_router  # noqa: E402
from studio_skills_routes import create_skills_router  # noqa: E402
from studio_mcp_routes import create_mcp_router  # noqa: E402
from mcp_client import McpManager  # noqa: E402
from skills import SkillRegistry  # noqa: E402


PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DIST_DIR = PROJECT_ROOT / "app" / "dist"

try:
    from fastapi import Request
except ImportError:  # pragma: no cover - fallback when FastAPI is not installed
    Request = Any  # type: ignore[misc,assignment]

from studio_models import BridgeCompanionBody
from studio_runtime import (
    GatewayProcessManager,
    current_studio_port as _current_studio_port,
    effective_env as _effective_env,
    is_loopback_host as _is_loopback_host,
    load_studio_settings as _load_studio_settings,
    save_studio_settings as _save_studio_settings,
)
from studio_admin_routes import create_admin_router, _active_preset_name  # noqa: E402
from studio_gateway_api import create_gateway_app


def create_app(
    *,
    project_root: Path = PROJECT_ROOT,
    config_path: Path | None = None,
    env_path: Path | None = None,
    chat_db_path: Path | None = None,
    stats_db_path: Path | None = None,
    media_db_path: Path | None = None,
    settings_path: Path | None = None,
    bridge_config_path: Path | None = None,
    workspace_state_path: Path | None = None,
    computer_state_path: Path | None = None,
    dist_dir: Path | None = None,
) -> Any:
    """Create the FastAPI application for SmartCore Studio."""
    from fastapi import FastAPI, HTTPException
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
    from fastapi.staticfiles import StaticFiles

    cfg_path = config_path or (project_root / "config.yaml")
    env_file = env_path or (project_root / ".env")
    example_file = project_root / ".env.example"
    cfg_settings_path = settings_path or (project_root / ".smartcore" / "settings.json")
    ui_dist_dir = dist_dir or (project_root / "app" / "dist")
    media_root = get_media_root(project_root)

    chat_store = ChatStore(chat_db_path)
    media_store = MediaStore(media_db_path)
    media_store.fail_interrupted_jobs()
    stats_logger = SmartCoreMetricsLogger(db_path=stats_db_path)
    browser_manager = BrowserSessionManager(
        media_dir=get_browser_media_dir(project_root),
        profile_dir=get_browser_profile_dir(project_root),
    )
    bridge_manager = WebBridgeManager(
        browser_manager=browser_manager,
        config_path=bridge_config_path or get_bridge_config_path(project_root),
        project_root=project_root,
    )
    workspace_manager = WorkspaceManager(
        state_path=workspace_state_path or get_workspace_state_path(project_root)
    )
    computer_manager = ComputerUseManager(
        state_path=computer_state_path or get_computer_state_path(project_root),
        media_root=media_root,
    )
    background_tasks: set[asyncio.Task[Any]] = set()
    # ${VAR} references in MCP env/headers resolve from the Key Vault .env.
    mcp_manager = McpManager(project_root, env_provider=lambda: _effective_env(env_file))
    initial_settings = _load_studio_settings(cfg_settings_path)
    gateway = GatewayProcessManager(
        project_root=project_root, config_path=cfg_path, env_path=env_file
    )
    gateway._host = str(initial_settings.get("host") or "127.0.0.1")
    gateway._port = int(initial_settings.get("port") or 4000)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if not env_file.exists():
            ensure_env_file(env_file, example_file)
        settings = _load_studio_settings(cfg_settings_path)
        if settings.get("auto_start_gateway"):
            try:
                gateway.start(
                    host=settings.get("host"),
                    port=settings.get("port"),
                    allow_partial_providers=bool(settings.get("allow_partial_providers", True)),
                )
            except Exception:
                logging.getLogger(__name__).exception(
                    "Studio could not auto-start the local gateway; check settings and provider configuration."
                )
        yield
        for task in list(background_tasks):
            task.cancel()
        await mcp_manager.shutdown()
        await browser_manager.close(include_persistent=True)
        gateway.stop()

    atexit.register(gateway.stop)

    app = FastAPI(title="SmartCore Studio API", version="2.0.0", lifespan=lifespan)
    studio_api_token = secrets.token_urlsafe(32)
    studio_port = _current_studio_port()
    local_ui_origin_re = re.compile(
        rf"^https?://(127\.0\.0\.1|localhost)(:(?:{studio_port}|5173))?$"
    )
    allowed_origin_regex = (
        rf"^(https?://(127\.0\.0\.1|localhost)(:(?:{studio_port}|5173))?"
        rf"|chrome-extension://[a-z0-9-]+|edge://.*)$"
    )

    def _is_valid_studio_token(request: Request) -> bool:
        supplied_token = request.headers.get("x-smartcore-studio-token", "")
        cookie_name = f"smartcore_studio_{_current_studio_port()}"
        cookie_token = request.cookies.get(cookie_name, "")
        return any(
            value and secrets.compare_digest(value, studio_api_token)
            for value in (supplied_token, cookie_token)
        )

    @app.middleware("http")
    async def restrict_studio_to_loopback(request: Request, call_next: Any) -> Any:
        # Studio controls local secrets, files, and computer actions. Do not trust
        # CORS as an access control: refuse non-loopback peers and Host headers
        # (also blocks DNS-rebinding requests before they reach any route).
        peer = request.client.host if request.client else ""
        host = request.url.hostname or ""
        if not (_is_loopback_host(peer) and _is_loopback_host(host)):
            return JSONResponse(
                {"detail": "SmartCore Studio is available only from this device."},
                status_code=403,
            )
        origin = request.headers.get("origin")
        if origin and not re.match(allowed_origin_regex, origin):
            return JSONResponse({"detail": "Untrusted request origin."}, status_code=403)

        path = request.url.path
        public_api_paths = {
            "/api/session",
            "/api/health",  # health polling is used by the paired browser extension
            "/api/bridge/companion",  # independently checks pairing token or Studio session token
        }
        if path.startswith("/api/") and path not in public_api_paths:
            if not _is_valid_studio_token(request):
                return JSONResponse({"detail": "Missing or invalid Studio session token."}, status_code=401)
        return await call_next(request)

    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=allowed_origin_regex,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.include_router(create_workspace_router(workspace_manager))
    skill_registry = SkillRegistry(project_root)
    app.include_router(create_skills_router(skill_registry))
    app.include_router(create_mcp_router(mcp_manager))
    app.include_router(create_computer_router(computer_manager, media_root))
    app.include_router(
        create_browser_router(
            browser_manager,
            config_path=cfg_path,
            env_path=env_file,
            gateway=gateway,
        )
    )
    app.include_router(
        create_media_router(
            media_store,
            media_root=media_root,
            env_path=env_file,
            background_tasks=background_tasks,
        )
    )

    def _build_companion_messages(payload: BridgeCompanionBody) -> list[dict[str, str]]:
        mode = (payload.mode or "ask").strip().lower()
        context_lines: list[str] = []
        if payload.page_title:
            context_lines.append(f"Page Title: {payload.page_title}")
        if payload.page_url:
            context_lines.append(f"Page URL: {payload.page_url}")
        if payload.selection:
            context_lines.append(f"Selected Text:\n{payload.selection[:4000]}")
        elif payload.page_text:
            context_lines.append(f"Page Excerpt:\n{payload.page_text[:6000]}")

        task_prompt = payload.prompt.strip()
        if not task_prompt:
            defaults = {
                "summarize": "Summarize the key points of this page clearly in structured bullet points.",
                "explain": "Explain the selected text or main topic simply with clear examples.",
                "key_points": "Extract actionable takeaways, key facts, and numbers from this content.",
                "translate_ar": "Translate this content into clear, natural Arabic while preserving technical terms and structure.",
                "translate_en": "Translate this content into clear, natural English while preserving technical terms and structure.",
                "rewrite": "Rewrite and polish this text so it is clearer, concise, and professional while keeping its original meaning.",
                "extract": "Extract key commands, code snippets, structured data, links, or entities from this content.",
                "reply": "Draft a helpful, concise reply or response based on this page or message.",
            }
            task_prompt = defaults.get(mode, "Help me understand this webpage.")

        user_content = (
            f"{task_prompt}\n\n---\n" + "\n".join(context_lines)
            if context_lines
            else task_prompt
        )
        return [
            {
                "role": "system",
                "content": (
                    "You are SmartCore Browser Companion. Answer in the same language as the user's request "
                    "using ONLY the provided page content and context. Be concise and accurate."
                ),
            },
            {"role": "user", "content": user_content},
        ]

    async def _route_chat_turn(
        *,
        requested_model: str,
        messages: list[ChatInputMessage],
        env_map: dict[str, str],
        gateway_base: str | None,
        master_key: str,
        preferred_provider: str | None = None,
        preferred_key_index: int | None = None,
        temperature: float = 0.7,
    ):
        is_bridge = requested_model.startswith("bridge/") or preferred_provider == "web_bridge"
        if is_bridge:
            bridge_model = requested_model if requested_model.startswith("bridge/") else "bridge/auto"
            async with aclosing(bridge_manager.stream_prompt(
                requested_model=bridge_model,
                messages=messages,
            )) as turn:
                async for event in turn:
                    yield event
            return

        async for event in stream_chat_completion(
            config_path=cfg_path,
            environ=env_map,
            messages=messages,
            requested_model=requested_model,
            gateway_url=gateway_base,
            master_key=master_key,
            preferred_provider=preferred_provider,
            preferred_key_index=preferred_key_index,
            temperature=temperature,
            stats_logger=stats_logger,
        ):
            yield event

    app.include_router(
        create_chat_router(
            chat_store,
            gateway=gateway,
            browser_manager=browser_manager,
            media_store=media_store,
            computer_manager=computer_manager,
            workspace_manager=workspace_manager,
            cfg_path=cfg_path,
            env_file=env_file,
            media_root=media_root,
            _route_chat_turn=_route_chat_turn,
            skill_registry=skill_registry,
            mcp_manager=mcp_manager,
        )
    )
    app.include_router(
        create_bridge_router(
            bridge_manager,
            gateway=gateway,
            chat_store=chat_store,
            project_root=project_root,
            cfg_path=cfg_path,
            env_file=env_file,
            _build_companion_messages=_build_companion_messages,
            _route_chat_turn=_route_chat_turn,
            verify_studio_token=_is_valid_studio_token,
        )
    )

    @app.get("/api/session")
    def api_session(request: Request) -> Any:
        origin = request.headers.get("origin")
        # The browser extension gets its own scoped pairing token; never expose
        # the Studio-wide capability to extension origins or unrelated local apps.
        if origin:
            same_origin = f"{request.url.scheme}://{request.url.netloc}".lower()
            if origin.lower() != same_origin and not local_ui_origin_re.match(origin):
                raise HTTPException(
                    status_code=403,
                    detail="Studio session is only available to the local UI.",
                )
        response = JSONResponse(
            {"token": studio_api_token},
            headers={"Cache-Control": "no-store, max-age=0"},
        )
        response.set_cookie(
            key=f"smartcore_studio_{_current_studio_port()}",
            value=studio_api_token,
            max_age=12 * 60 * 60,
            httponly=True,
            secure=request.url.scheme == "https",
            samesite="strict",
            path="/",
        )
        return response

    @app.get("/api/health")
    def api_health() -> dict[str, Any]:
        config = read_config(cfg_path)
        settings = _load_studio_settings(cfg_settings_path)
        cfg_models = list(
            dict.fromkeys(
                str(d["model_name"])
                for d in config.get("model_list", [])
                if isinstance(d, dict) and d.get("model_name")
            )
        )
        bridge_models = bridge_manager.get_available_bridge_models()
        return {
            "ok": True,
            "version": "2.0.0",
            "gateway": gateway.status(),
            "active_preset": _active_preset_name(config),
            "settings": settings,
            "models": list(dict.fromkeys([*cfg_models, *bridge_models])),
            "bridge_models": bridge_models,
        }

    @app.get("/api/capabilities")
    def api_capabilities() -> dict[str, Any]:
        return {
            "phase": 5,
            "modules": [
                {"id": "gateway", "name": "LiteLLM OpenAI Gateway", "status": "ready"},
                {"id": "multi_key", "name": "Multi-Key Pool & Auto Fallback", "status": "ready"},
                {"id": "chat", "name": "Built-in Multi-Model Chat", "status": "ready"},
                {"id": "workspace_agent", "name": "Local Workspace Folder & Approval Agent", "status": "ready"},
                {"id": "computer_use", "name": "Computer Use, Terminal & App Control", "status": "ready"},
                {"id": "integrations", "name": "IDE & Client Integrations", "status": "ready"},
                {"id": "browser_agent", "name": "Browser Automation (Playwright)", "status": "ready"},
                {"id": "web_bridge", "name": "Web Chat Bridge & Extension", "status": "ready"},
                {"id": "image_studio", "name": "Image Generation (BYOK)", "status": "ready"},
                {"id": "video_studio", "name": "Video Generation (BYOK)", "status": "ready"},
            ],
        }

    app.include_router(
        create_admin_router(
            cfg_path=cfg_path,
            env_file=env_file,
            example_file=example_file,
            cfg_settings_path=cfg_settings_path,
            project_root=project_root,
            gateway=gateway,
            stats_db_path=stats_db_path,
        )
    )

    if ui_dist_dir.is_dir():
        assets_dir = ui_dist_dir / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

        @app.get("/")
        def serve_index() -> FileResponse:
            return FileResponse(ui_dist_dir / "index.html")

    return app


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("studio", "gateway"), default="studio")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=4010)
    parser.add_argument("--config", type=Path, default=PROJECT_ROOT / "config.yaml")
    parser.add_argument("--env-file", type=Path, default=PROJECT_ROOT / ".env")
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=PROJECT_ROOT,
        help="Writable workspace directory for .env, config.yaml, and .smartcore/ state.",
    )
    parser.add_argument(
        "--dist-dir",
        type=Path,
        default=DEFAULT_DIST_DIR,
        help="Built frontend dist directory to serve.",
    )
    parser.add_argument(
        "--open",
        action="store_true",
        help="Open the SmartCore Studio web UI in the default browser after start.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    import uvicorn
    import webbrowser

    args = build_parser().parse_args(argv)
    if args.mode == "studio" and not _is_loopback_host(args.host):
        build_parser().error(
            "SmartCore Studio must bind to localhost/loopback; remote binding is disabled for security."
        )
    os.environ["SMARTCORE_DATA_DIR"] = str(args.data_dir)
    if args.mode == "studio":
        os.environ["SMARTCORE_STUDIO_PORT"] = str(args.port)
    load_env_file(args.env_file)
    state_dir = args.data_dir / ".smartcore"
    if args.mode == "gateway":
        app = create_gateway_app(
            project_root=args.data_dir,
            config_path=args.config,
            env_path=args.env_file,
            stats_db_path=state_dir / "stats.db",
        )
    else:
        app = create_app(
            project_root=args.data_dir,
            config_path=args.config,
            env_path=args.env_file,
            chat_db_path=state_dir / "chat.db",
            stats_db_path=state_dir / "stats.db",
            media_db_path=state_dir / "media.db",
            settings_path=state_dir / "settings.json",
            workspace_state_path=state_dir / "workspaces.json",
            dist_dir=args.dist_dir,
        )
        if args.open:
            threading.Timer(
                1.2, lambda: webbrowser.open(f"http://{args.host}:{args.port}")
            ).start()
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
