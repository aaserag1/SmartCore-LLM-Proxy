#!/usr/bin/env python3
"""Local Control Plane & Chat API server for SmartCore Studio."""

from __future__ import annotations

import argparse
import asyncio
import atexit
from collections import deque
from contextlib import asynccontextmanager
import io
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import threading
import time
from typing import Any
import urllib.request
import uuid
import zipfile

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from browser_agent import (  # noqa: E402
    BrowserSessionManager,
    get_browser_media_dir,
    get_browser_profile_dir,
    run_ai_browser_task,
)
from web_bridge import WebBridgeManager, get_bridge_config_path, get_extension_dir  # noqa: E402
from workspace_agent import (  # noqa: E402
    WorkspaceManager,
    get_workspace_state_path,
    list_workspace_tree,
    read_workspace_file,
    run_workspace_chat_turn,
    validate_workspace_root,
)
from computer_agent import (  # noqa: E402
    QUICK_APPS,
    ComputerUseManager,
    capture_screen,
    get_computer_state_path,
    get_system_info,
    list_os_directory,
    list_processes,
    run_computer_chat_turn,
)
from chat_engine import ChatStore, stream_chat_completion  # noqa: E402
from check_config import (  # noqa: E402
    collect_environment_references,
    ensure_env_file,
    find_litellm_executable,
    generate_master_key,
    load_env_file,
    mask_secret,
    parse_env_file,
    read_config,
    resolve_listener_address,
    resolve_provider_keys,
    split_key_values,
    update_env_variables,
)
from doctor import probe_provider_key, run_diagnostics  # noqa: E402
from media_studio import (  # noqa: E402
    MediaStore,
    generate_image,
    get_media_root,
    start_video_job,
)
from metrics_callback import SmartCoreMetricsLogger  # noqa: E402
from presets import PRESETS, get_preset_names, write_preset_config  # noqa: E402
from stats import reset_stats, summarize_stats  # noqa: E402


PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SETTINGS_PATH = PROJECT_ROOT / ".smartcore" / "settings.json"
DEFAULT_DIST_DIR = PROJECT_ROOT / "app" / "dist"

try:
    from fastapi import Header, Request, WebSocket, WebSocketDisconnect
    from pydantic import BaseModel, Field
except ImportError:  # pragma: no cover - fallback when fastapi/pydantic not installed
    Header = Any  # type: ignore[misc,assignment]
    Request = Any  # type: ignore[misc,assignment]
    WebSocket = Any  # type: ignore[misc,assignment]
    WebSocketDisconnect = Exception  # type: ignore[misc,assignment]

    class BaseModel:  # type: ignore[no-redef]
        pass

    def Field(*_args: Any, **_kwargs: Any) -> Any:  # type: ignore[no-redef]
        return None


class GatewayStartBody(BaseModel):
    host: str | None = None
    port: int | None = None
    allow_partial_providers: bool | None = None


class KeyUpdateBody(BaseModel):
    env_var: str
    keys: list[str] | None = None
    raw_keys: str | None = None


class KeyActionBody(BaseModel):
    env_var: str
    index: int = Field(ge=1)


class KeyProbeBody(BaseModel):
    provider: str
    env_var: str
    index: int = Field(default=1, ge=1)


class PresetApplyBody(BaseModel):
    preset: str
    restart_if_running: bool = True


class SettingsBody(BaseModel):
    language: str | None = None
    auto_start_gateway: bool | None = None
    allow_partial_providers: bool | None = None
    host: str | None = None
    port: int | None = None


class ChatCreateBody(BaseModel):
    title: str = "New Chat"
    model: str = "smart-core"


class ChatMessageBody(BaseModel):
    content: str
    model: str = "smart-core"
    preferred_provider: str | None = None
    preferred_key_index: int | None = None
    temperature: float = 0.7
    stream: bool = True
    use_browser: bool = False
    use_computer: bool = False
    workspace_root: str | None = None
    allow_workspace_mutations: bool = True


class BrowserNavigateBody(BaseModel):
    url: str
    headless: bool | None = None


class BrowserClickBody(BaseModel):
    selector: str


class BrowserFillBody(BaseModel):
    selector: str
    value: str
    submit: bool = False


class BrowserTaskBody(BaseModel):
    task: str
    start_url: str | None = None
    model: str = "smart-core"
    headless: bool = True
    max_steps: int = Field(default=5, ge=1, le=10)


class ImageGenerateBody(BaseModel):
    prompt: str
    provider: str = "auto"
    model: str = ""
    aspect_ratio: str = "1:1"


class VideoGenerateBody(BaseModel):
    prompt: str
    provider: str = "auto"
    model: str = ""
    aspect_ratio: str = "16:9"
    duration_seconds: int = Field(default=8, ge=2, le=16)


class BridgeSettingsBody(BaseModel):
    webhook_url: str | None = None
    webhook_secret: str | None = None
    rate_limit_ms: int | None = None
    send_history: bool | None = None


class BridgeAdapterBody(BaseModel):
    id: str
    name: str = ""
    url: str = "https://example.com"
    host_patterns: list[str] = Field(default_factory=list)
    input_selectors: list[str] = Field(default_factory=list)
    send_selectors: list[str] = Field(default_factory=list)
    response_selectors: list[str] = Field(default_factory=list)
    stop_selectors: list[str] = Field(default_factory=list)
    submit_on_enter: bool = True


class BridgePlaywrightOpenBody(BaseModel):
    adapter_id: str = "deepseek"
    url: str | None = None


class BridgeTestBody(BaseModel):
    target_model: str = "bridge/auto"
    prompt: str


class BridgeTabToggleBody(BaseModel):
    enabled: bool = True


class BridgeCompanionBody(BaseModel):
    mode: str = "ask"
    prompt: str = ""
    page_title: str = ""
    page_url: str = ""
    selection: str = ""
    page_text: str = ""
    model: str = "smart-core"
    preferred_provider: str | None = None
    conversation_id: str | None = None
    save_to_chat: bool = True
    stream: bool = True


class WorkspaceOpenBody(BaseModel):
    path: str


class ComputerTerminalBody(BaseModel):
    command: str
    cwd: str | None = None
    timeout_s: int = 25


class ComputerLaunchBody(BaseModel):
    app: str | None = None
    path: str | None = None
    url: str | None = None


class ComputerMouseBody(BaseModel):
    action: str = "click"
    x: int = 0
    y: int = 0
    button: str = "left"
    scroll_delta: int = 0


class ComputerKeyboardBody(BaseModel):
    text: str | None = None
    keys: str | None = None


def _effective_env(env_path: Path) -> dict[str, str]:
    merged = dict(os.environ)
    if env_path.is_file():
        merged.update(parse_env_file(env_path))
    return merged


class GatewayProcessManager:
    """Manage the local LiteLLM proxy process cleanly across platforms."""

    def __init__(self, *, project_root: Path, config_path: Path, env_path: Path) -> None:
        self.project_root = project_root
        self.config_path = config_path
        self.env_path = env_path
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None
        self._logs: deque[str] = deque(maxlen=400)
        self._started_at: float | None = None
        self._host = "127.0.0.1"
        self._port = 4000
        self._allow_partial = False
        self._last_error: str | None = None

    def _append_log(self, line: str) -> None:
        clean = line.rstrip("\r\n")
        if clean:
            self._logs.append(clean)

    def _reader_loop(self, proc: subprocess.Popen[str]) -> None:
        if proc.stdout is None:
            return
        try:
            for line in iter(proc.stdout.readline, ""):
                self._append_log(line)
        except Exception:
            pass

    def _probe_liveliness(self, host: str, port: int) -> bool:
        probe_host = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
        try:
            with socket.create_connection((probe_host, port), timeout=0.6):
                pass
        except OSError:
            return False

        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(
                f"http://{probe_host}:{port}/health/liveliness", timeout=1.2
            ) as resp:
                return resp.status == 200
        except Exception:
            return False

    def status(self) -> dict[str, Any]:
        with self._lock:
            proc = self._proc
            host = self._host
            port = self._port
            started_at = self._started_at
            last_error = self._last_error
            allow_partial = self._allow_partial

        if proc is None:
            state = "running" if self._probe_liveliness(host, port) else "stopped"
            pid = None
        elif proc.poll() is not None:
            code = proc.returncode
            with self._lock:
                self._proc = None
                self._started_at = None
                if code != 0:
                    self._last_error = f"Gateway exited with code {code}."
                last_error = self._last_error
            state = "error" if code != 0 else "stopped"
            pid = None
        else:
            pid = proc.pid
            state = "running" if self._probe_liveliness(host, port) else "starting"

        return {
            "status": state,
            "pid": pid,
            "host": host,
            "port": port,
            "url": f"http://{host}:{port}/v1",
            "allow_partial_providers": allow_partial,
            "uptime_seconds": round(time.time() - started_at, 1) if started_at and pid else 0.0,
            "last_error": last_error,
        }

    def start(
        self,
        *,
        host: str | None = None,
        port: int | None = None,
        allow_partial_providers: bool = False,
    ) -> dict[str, Any]:
        with self._lock:
            if self._proc is not None and self._proc.poll() is None:
                return self.status()

            env_map = _effective_env(self.env_path)
            resolved_host, resolved_port = resolve_listener_address(host, port, env_map)
            self._host = resolved_host
            self._port = resolved_port
            self._allow_partial = allow_partial_providers
            self._last_error = None
            self._logs.clear()

            if not getattr(sys, "frozen", False) and find_litellm_executable():
                cmd = [
                    sys.executable,
                    str(SCRIPTS_DIR / "start_proxy.py"),
                    "--config",
                    str(self.config_path),
                    "--env-file",
                    str(self.env_path),
                    "--host",
                    resolved_host,
                    "--port",
                    str(resolved_port),
                ]
                if allow_partial_providers:
                    cmd.append("--allow-partial-providers")
            else:
                exe_or_script = (
                    [sys.executable]
                    if getattr(sys, "frozen", False)
                    else [sys.executable, str(SCRIPTS_DIR / "studio_api.py")]
                )
                cmd = [
                    *exe_or_script,
                    "--mode",
                    "gateway",
                    "--host",
                    resolved_host,
                    "--port",
                    str(resolved_port),
                    "--config",
                    str(self.config_path),
                    "--env-file",
                    str(self.env_path),
                    "--data-dir",
                    str(self.project_root),
                ]

            child_env = os.environ.copy()
            child_env["PYTHONUNBUFFERED"] = "1"
            child_env.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")
            child_env.setdefault("SMARTCORE_DATA_DIR", str(self.project_root))
            studio_port = os.environ.get("SMARTCORE_STUDIO_PORT", "4010").strip() or "4010"
            child_env.setdefault("SMARTCORE_STUDIO_URL", f"http://127.0.0.1:{studio_port}")
            existing_no_proxy = child_env.get("NO_PROXY", "")
            if "127.0.0.1" not in existing_no_proxy:
                child_env["NO_PROXY"] = (
                    f"127.0.0.1,localhost,{existing_no_proxy}".strip(",")
                )

            self._proc = subprocess.Popen(
                cmd,
                cwd=self.project_root,
                env=child_env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
            self._started_at = time.time()
            threading.Thread(
                target=self._reader_loop, args=(self._proc,), daemon=True
            ).start()

        return self.status()

    def stop(self) -> dict[str, Any]:
        with self._lock:
            proc = self._proc
            self._proc = None
            self._started_at = None

        if proc is not None and proc.poll() is None:
            self._append_log("[INFO] Stopping SmartCore gateway...")
            if os.name == "nt":
                subprocess.run(
                    ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                    capture_output=True,
                )
            else:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
        return self.status()

    def restart(
        self,
        *,
        host: str | None = None,
        port: int | None = None,
        allow_partial_providers: bool = False,
    ) -> dict[str, Any]:
        self.stop()
        return self.start(
            host=host,
            port=port,
            allow_partial_providers=allow_partial_providers,
        )

    def logs(self) -> list[str]:
        return list(self._logs)


def _load_studio_settings(path: Path) -> dict[str, Any]:
    defaults = {
        "language": "ar",
        "auto_start_gateway": False,
        "allow_partial_providers": True,
        "host": "127.0.0.1",
        "port": 4000,
    }
    if path.is_file():
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                defaults.update(saved)
        except Exception:
            pass
    return defaults


def _save_studio_settings(path: Path, data: dict[str, Any]) -> dict[str, Any]:
    path.parent.mkdir(parents=True, exist_ok=True)
    current = _load_studio_settings(path)
    current.update(data)
    path.write_text(json.dumps(current, indent=2), encoding="utf-8")
    return current


def _active_preset_name(config: dict[str, Any]) -> str:
    for name, preset in PRESETS.items():
        if config == preset.config:
            return name
    return "custom"


def _build_key_inventory(config_path: Path, env_path: Path) -> dict[str, Any]:
    env_map = _effective_env(env_path)
    config = read_config(config_path)

    known_providers = [
        ("gemini", "GEMINI_API_KEY", "Google Gemini (Chat, Images, Veo)"),
        ("deepseek", "DEEPSEEK_API_KEY", "DeepSeek (Chat & Reasoning)"),
        ("groq", "GROQ_API_KEY", "Groq (Fast Inference)"),
        ("openrouter", "OPENROUTER_API_KEY", "OpenRouter"),
        ("openai", "OPENAI_API_KEY", "OpenAI (Chat & Images)"),
        ("fal", "FAL_KEY", "fal.ai (Images & Video)"),
    ]
    providers: list[dict[str, Any]] = []
    seen_vars: set[str] = set()

    for provider_id, var_name, label in known_providers:
        seen_vars.add(var_name)
        keys = resolve_provider_keys(var_name, env_map)
        providers.append(
            {
                "provider": provider_id,
                "env_var": var_name,
                "pool_var": f"{var_name}S",
                "label": label,
                "configured": len(keys) > 0,
                "key_count": len(keys),
                "keys": [
                    {"index": idx, "masked": mask_secret(val)}
                    for idx, val in enumerate(keys, start=1)
                ],
            }
        )

    master_key = env_map.get("LITELLM_MASTER_KEY", "").strip()
    return {
        "env_exists": env_path.is_file(),
        "master_key": {
            "configured": bool(master_key),
            "valid": master_key.startswith("sk-") and len(master_key) >= 24,
            "masked": mask_secret(master_key) if master_key else "",
            "value": master_key,
        },
        "providers": providers,
        "available_models": [
            str(dep["model_name"])
            for dep in config.get("model_list", [])
            if isinstance(dep, dict) and dep.get("model_name")
        ],
    }


def _rewrite_provider_pool_env(
    env_path: Path, example_path: Path, env_var: str, keys: list[str]
) -> None:
    """Persist a provider's key list cleanly into single + plural env vars."""
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in keys:
        val = item.strip()
        if val and val not in seen:
            seen.add(val)
            cleaned.append(val)

    env_map = parse_env_file(env_path) if env_path.is_file() else {}
    updates: dict[str, str | None] = {}
    # Clear old numbered variables for this provider so UI edits stay canonical
    for existing_name in list(env_map):
        if existing_name.startswith(f"{env_var}_") and existing_name[len(env_var) + 1 :].isdigit():
            updates[existing_name] = None

    pool_var = f"{env_var}S" if not env_var.endswith("S") else env_var
    if not cleaned:
        updates[env_var] = ""
        updates[pool_var] = None
    elif len(cleaned) == 1:
        updates[env_var] = cleaned[0]
        updates[pool_var] = None
    else:
        updates[env_var] = cleaned[0]
        updates[pool_var] = ",".join(cleaned[1:])

    update_env_variables(env_path, updates, example_path=example_path)
    for k, v in updates.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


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
    from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
    from fastapi.staticfiles import StaticFiles

    cfg_path = config_path or (project_root / "config.yaml")
    env_file = env_path or (project_root / ".env")
    example_file = project_root / ".env.example"
    cfg_settings_path = settings_path or (project_root / ".smartcore" / "settings.json")
    ui_dist_dir = dist_dir or (project_root / "app" / "dist")
    media_root = get_media_root(project_root)

    chat_store = ChatStore(chat_db_path)
    media_store = MediaStore(media_db_path)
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
                pass
        yield
        for task in list(background_tasks):
            task.cancel()
        await browser_manager.close(include_persistent=True)
        gateway.stop()

    atexit.register(gateway.stop)

    app = FastAPI(title="SmartCore Studio API", version="2.0.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=r"^(https?://(127\.0\.0\.1|localhost)(:\d+)?|file://.*|chrome-extension://[a-z0-9-]+|edge://.*)$",
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _current_studio_port() -> int:
        try:
            return int(os.environ.get("SMARTCORE_STUDIO_PORT", "4010") or 4010)
        except ValueError:
            return 4010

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
        messages: list[dict[str, str]],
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
            async for event in bridge_manager.stream_prompt(
                requested_model=bridge_model,
                messages=messages,
            ):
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

    @app.post("/api/gateway/start")
    def api_gateway_start(body: GatewayStartBody | None = None) -> dict[str, Any]:
        settings = _load_studio_settings(cfg_settings_path)
        payload = body or GatewayStartBody()
        allow_partial = (
            payload.allow_partial_providers
            if payload.allow_partial_providers is not None
            else bool(settings.get("allow_partial_providers", True))
        )
        try:
            return gateway.start(
                host=payload.host or settings.get("host"),
                port=payload.port or settings.get("port"),
                allow_partial_providers=allow_partial,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/gateway/stop")
    def api_gateway_stop() -> dict[str, Any]:
        return gateway.stop()

    @app.post("/api/gateway/restart")
    def api_gateway_restart(body: GatewayStartBody | None = None) -> dict[str, Any]:
        settings = _load_studio_settings(cfg_settings_path)
        payload = body or GatewayStartBody()
        allow_partial = (
            payload.allow_partial_providers
            if payload.allow_partial_providers is not None
            else bool(settings.get("allow_partial_providers", True))
        )
        return gateway.restart(
            host=payload.host or settings.get("host"),
            port=payload.port or settings.get("port"),
            allow_partial_providers=allow_partial,
        )

    @app.get("/api/gateway/logs")
    def api_gateway_logs() -> dict[str, Any]:
        return {"lines": gateway.logs()}

    @app.get("/api/keys")
    def api_get_keys() -> dict[str, Any]:
        return _build_key_inventory(cfg_path, env_file)

    @app.put("/api/keys")
    def api_update_keys(body: KeyUpdateBody) -> dict[str, Any]:
        if not body.env_var.isidentifier():
            raise HTTPException(status_code=400, detail="Invalid environment variable name.")
        if body.keys is not None:
            key_list = body.keys
        elif body.raw_keys is not None:
            key_list = split_key_values(body.raw_keys)
        else:
            raise HTTPException(status_code=400, detail="Provide keys or raw_keys.")
        _rewrite_provider_pool_env(env_file, example_file, body.env_var, key_list)
        return _build_key_inventory(cfg_path, env_file)

    @app.post("/api/keys/add")
    def api_add_keys(body: KeyUpdateBody) -> dict[str, Any]:
        if not body.env_var.isidentifier():
            raise HTTPException(status_code=400, detail="Invalid environment variable name.")
        additions = (
            body.keys
            if body.keys is not None
            else split_key_values(body.raw_keys or "")
        )
        if not additions:
            raise HTTPException(status_code=400, detail="Provide at least one key to add.")
        existing = resolve_provider_keys(body.env_var, _effective_env(env_file))
        _rewrite_provider_pool_env(
            env_file, example_file, body.env_var, existing + additions
        )
        return _build_key_inventory(cfg_path, env_file)

    @app.post("/api/keys/promote")
    def api_promote_key(body: KeyActionBody) -> dict[str, Any]:
        env_map = _effective_env(env_file)
        keys = resolve_provider_keys(body.env_var, env_map)
        if body.index > len(keys):
            raise HTTPException(status_code=404, detail="Key index out of range.")
        selected = keys.pop(body.index - 1)
        keys.insert(0, selected)
        _rewrite_provider_pool_env(env_file, example_file, body.env_var, keys)
        return _build_key_inventory(cfg_path, env_file)

    @app.post("/api/keys/remove")
    def api_remove_key(body: KeyActionBody) -> dict[str, Any]:
        env_map = _effective_env(env_file)
        keys = resolve_provider_keys(body.env_var, env_map)
        if body.index > len(keys):
            raise HTTPException(status_code=404, detail="Key index out of range.")
        keys.pop(body.index - 1)
        _rewrite_provider_pool_env(env_file, example_file, body.env_var, keys)
        return _build_key_inventory(cfg_path, env_file)

    @app.post("/api/keys/probe")
    def api_probe_key(body: KeyProbeBody) -> dict[str, Any]:
        env_map = _effective_env(env_file)
        keys = resolve_provider_keys(body.env_var, env_map)
        if body.index > len(keys):
            raise HTTPException(status_code=404, detail="Key index out of range.")
        result = probe_provider_key(
            body.provider, keys[body.index - 1], key_index=body.index
        )
        return {"name": result.name, "status": result.status, "detail": result.detail}

    @app.post("/api/keys/master/rotate")
    def api_rotate_master_key() -> dict[str, Any]:
        new_key = generate_master_key()
        update_env_variables(
            env_file, {"LITELLM_MASTER_KEY": new_key}, example_path=example_file
        )
        os.environ["LITELLM_MASTER_KEY"] = new_key
        return _build_key_inventory(cfg_path, env_file)

    @app.get("/api/presets")
    def api_get_presets() -> dict[str, Any]:
        config = read_config(cfg_path)
        return {
            "active": _active_preset_name(config),
            "presets": [
                {
                    "name": p.name,
                    "summary": p.summary,
                    "summary_ar": p.summary_ar,
                    "models": list(
                        dict.fromkeys(
                            str(d["model_name"])
                            for d in p.config.get("model_list", [])
                            if isinstance(d, dict)
                        )
                    ),
                    "env_vars": sorted(collect_environment_references(p.config.get("model_list", []))),
                }
                for p in PRESETS.values()
            ],
        }

    @app.post("/api/presets/apply")
    def api_apply_preset(body: PresetApplyBody) -> dict[str, Any]:
        if body.preset not in get_preset_names():
            raise HTTPException(status_code=400, detail=f"Unknown preset: {body.preset}")
        write_preset_config(body.preset, cfg_path)
        gw_status = gateway.status()
        if body.restart_if_running and gw_status["status"] in ("running", "starting"):
            settings = _load_studio_settings(cfg_settings_path)
            gw_status = gateway.restart(
                host=settings.get("host"),
                port=settings.get("port"),
                allow_partial_providers=bool(settings.get("allow_partial_providers", True)),
            )
        return {"ok": True, "active": body.preset, "gateway": gw_status}

    @app.get("/api/stats")
    def api_get_stats(hours: int | None = None) -> dict[str, Any]:
        return summarize_stats(stats_db_path, since_hours=hours)

    @app.post("/api/stats/reset")
    def api_reset_stats() -> dict[str, Any]:
        reset_stats(stats_db_path)
        return summarize_stats(stats_db_path)

    @app.get("/api/doctor")
    def api_doctor(offline: bool = True, allow_partial: bool = True) -> dict[str, Any]:
        settings = _load_studio_settings(cfg_settings_path)
        return run_diagnostics(
            config_path=cfg_path,
            env_path=env_file,
            host=settings.get("host"),
            port=settings.get("port"),
            offline=offline,
            allow_partial_providers=allow_partial,
            project_root=project_root,
        )

    @app.get("/api/settings")
    def api_get_settings() -> dict[str, Any]:
        return _load_studio_settings(cfg_settings_path)

    @app.put("/api/settings")
    def api_put_settings(body: SettingsBody) -> dict[str, Any]:
        patch = {k: v for k, v in body.model_dump().items() if v is not None}
        if "port" in patch and not (1 <= int(patch["port"]) <= 65535):
            raise HTTPException(status_code=400, detail="Port must be between 1 and 65535.")
        saved = _save_studio_settings(cfg_settings_path, patch)
        env_updates: dict[str, str | None] = {}
        if "host" in patch:
            env_updates["HOST"] = str(patch["host"])
        if "port" in patch:
            env_updates["PORT"] = str(patch["port"])
        if env_updates:
            update_env_variables(env_file, env_updates, example_path=example_file)
        return saved

    @app.get("/api/integrations")
    def api_integrations() -> dict[str, Any]:
        gw = gateway.status()
        env_map = _effective_env(env_file)
        master_key = env_map.get("LITELLM_MASTER_KEY", "").strip() or "YOUR_LITELLM_MASTER_KEY"
        base_url = gw["url"]
        return {
            "base_url": base_url,
            "master_key_masked": mask_secret(master_key) if master_key != "YOUR_LITELLM_MASTER_KEY" else "",
            "clients": [
                {
                    "id": "hermes",
                    "name": "Hermes AI",
                    "description": "Set OpenAI-compatible gateway URL, API key, and model name.",
                    "config": {
                        "Base URL": base_url,
                        "API Key": master_key,
                        "Model": "smart-core",
                    },
                },
                {
                    "id": "cline",
                    "name": "Cline / Roo Code",
                    "description": "VS Code extension OpenAI Compatible provider settings.",
                    "config": {
                        "API Provider": "OpenAI Compatible",
                        "Base URL": base_url,
                        "API Key": master_key,
                        "Model ID": "smart-core",
                    },
                },
                {
                    "id": "continue",
                    "name": "Continue.dev",
                    "description": "Add to ~/.continue/config.yaml",
                    "snippet": (
                        "models:\n"
                        "  - name: SmartCore Fast\n"
                        "    provider: openai\n"
                        "    model: smart-core\n"
                        f"    apiBase: {base_url}\n"
                        f"    apiKey: {master_key}\n"
                    ),
                },
                {
                    "id": "python",
                    "name": "OpenAI Python SDK",
                    "description": "Drop-in replacement using official OpenAI client.",
                    "snippet": (
                        "from openai import OpenAI\n\n"
                        f"client = OpenAI(base_url={base_url!r}, api_key={master_key!r})\n"
                        'resp = client.chat.completions.create(\n'
                        '    model="smart-core",\n'
                        '    messages=[{"role": "user", "content": "Hello!"}],\n'
                        ")\n"
                        "print(resp.choices[0].message.content)\n"
                    ),
                },
                {
                    "id": "curl",
                    "name": "cURL",
                    "description": "Quick terminal verification command.",
                    "snippet": (
                        f"curl {base_url}/chat/completions \\\n"
                        f'  -H "Authorization: Bearer {master_key}" \\\n'
                        '  -H "Content-Type: application/json" \\\n'
                        '  -d \'{"model":"smart-core","messages":[{"role":"user","content":"Hello!"}]}\'\n'
                    ),
                },
                {
                    "id": "web_bridge",
                    "name": "IDE / OpenAI SDK -> Web Chat Bridge",
                    "description": "Use your active Chrome/Edge or Playwright web chat tab from any OpenAI-compatible client.",
                    "config": {
                        "Base URL": f"http://127.0.0.1:{_current_studio_port()}/v1",
                        "API Key": master_key,
                        "Model": "bridge/auto",
                    },
                },
            ],
        }

    @app.get("/api/chats")
    def api_list_chats() -> dict[str, Any]:
        return {"conversations": chat_store.list_conversations()}

    @app.post("/api/chats")
    def api_create_chat(body: ChatCreateBody | None = None) -> dict[str, Any]:
        payload = body or ChatCreateBody()
        return chat_store.create_conversation(title=payload.title, model=payload.model)

    @app.get("/api/chats/{conv_id}")
    def api_get_chat(conv_id: str) -> dict[str, Any]:
        conv = chat_store.get_conversation(conv_id)
        if conv is None:
            raise HTTPException(status_code=404, detail="Conversation not found.")
        return conv

    @app.delete("/api/chats/{conv_id}")
    def api_delete_chat(conv_id: str) -> dict[str, Any]:
        if not chat_store.delete_conversation(conv_id):
            raise HTTPException(status_code=404, detail="Conversation not found.")
        return {"ok": True}

    @app.post("/api/chats/{conv_id}/messages")
    async def api_send_message(conv_id: str, body: ChatMessageBody) -> Any:
        conv = chat_store.get_conversation(conv_id)
        if conv is None:
            raise HTTPException(status_code=404, detail="Conversation not found.")

        text = body.content.strip()
        if not text:
            raise HTTPException(status_code=400, detail="Message content cannot be empty.")

        # Auto-title new conversations from the first user prompt
        if not conv["messages"] and conv["title"] in ("New Chat", "محادثة جديدة"):
            auto_title = text[:48] + ("..." if len(text) > 48 else "")
            chat_store.update_conversation(conv_id, title=auto_title, model=body.model)
        else:
            chat_store.update_conversation(conv_id, model=body.model)

        user_msg = chat_store.add_message(
            conv_id,
            role="user",
            content=text,
            model_requested=body.model,
        )
        history = [
            {"role": m["role"], "content": m["content"]}
            for m in conv["messages"]
            if m["role"] in ("system", "user", "assistant")
        ] + [{"role": "user", "content": text}]

        env_map = _effective_env(env_file)
        gw = gateway.status()
        gateway_base = (
            f"http://{gw['host']}:{gw['port']}"
            if gw["status"] == "running"
            else None
        )
        master_key = env_map.get("LITELLM_MASTER_KEY", "").strip()

        async def _run_chat_turn():
            if text.startswith("/image "):
                prompt_text = text[7:].strip()
                try:
                    asset = await generate_image(
                        store=media_store,
                        media_root=media_root,
                        environ=env_map,
                        prompt=prompt_text,
                        provider=body.preferred_provider or "auto",
                    )
                    reply_text = (
                        f"![Generated Image]({asset['file_url']})\n\n"
                        f"Generated with `{asset['provider']}/{asset['model']}` ({asset['key_label']})."
                    )
                    yield {
                        "type": "meta",
                        "model_used": asset["model"],
                        "provider": asset["provider"],
                        "key_label": asset["key_label"],
                        "is_fallback": False,
                    }
                    yield {"type": "delta", "content": reply_text}
                    yield {
                        "type": "done",
                        "content": reply_text,
                        "model_used": asset["model"],
                        "provider": asset["provider"],
                        "key_label": asset["key_label"],
                        "is_fallback": False,
                        "latency_ms": 0.0,
                        "total_tokens": 0,
                    }
                except Exception as exc:
                    yield {"type": "error", "message": str(exc)}
                return

            if text.startswith("/web ") or body.use_browser:
                query_text = text[5:].strip() if text.startswith("/web ") else text
                url_match = re.search(r"https?://\S+", query_text)
                start_url = url_match.group(0) if url_match else None
                try:
                    res = await run_ai_browser_task(
                        browser=browser_manager,
                        config_path=cfg_path,
                        environ=env_map,
                        task=query_text,
                        model=body.model,
                        start_url=start_url,
                        headless=True,
                        gateway_url=gateway_base,
                        master_key=master_key,
                    )
                    last_snap = res["state"].get("screenshot_url", "")
                    snap_md = f"\n\n![Browser Screenshot]({last_snap})" if last_snap else ""
                    reply_text = f"{res['answer']}{snap_md}"
                    yield {
                        "type": "meta",
                        "model_used": body.model,
                        "provider": "playwright",
                        "key_label": res["state"].get("engine", "browser"),
                        "is_fallback": False,
                    }
                    yield {"type": "delta", "content": reply_text}
                    yield {
                        "type": "done",
                        "content": reply_text,
                        "model_used": body.model,
                        "provider": "playwright",
                        "key_label": res["state"].get("engine", "browser"),
                        "is_fallback": False,
                        "latency_ms": 0.0,
                        "total_tokens": 0,
                    }
                except Exception as exc:
                    yield {"type": "error", "message": str(exc)}
                return

            if text.startswith("/pc ") or body.use_computer:
                ws_root = None
                if body.workspace_root and body.workspace_root.strip():
                    try:
                        ws_root = validate_workspace_root(body.workspace_root)
                    except ValueError as exc:
                        yield {"type": "error", "message": str(exc)}
                        return
                pc_history = list(history)
                if text.startswith("/pc "):
                    pc_history[-1] = {"role": "user", "content": text[4:].strip() or text}
                async for event in run_computer_chat_turn(
                    computer_manager=computer_manager,
                    conversation_id=conv_id,
                    history=pc_history,
                    media_root=media_root,
                    allow_mutations=bool(body.allow_workspace_mutations),
                    workspace_manager=workspace_manager,
                    workspace_root=ws_root,
                    llm_runner=lambda step_msgs: _route_chat_turn(
                        requested_model=body.model,
                        messages=step_msgs,
                        env_map=env_map,
                        gateway_base=gateway_base,
                        master_key=master_key,
                        preferred_provider=body.preferred_provider,
                        preferred_key_index=body.preferred_key_index,
                        temperature=0.2,
                    ),
                ):
                    yield event
                return

            if body.workspace_root and body.workspace_root.strip():
                try:
                    ws_root = validate_workspace_root(body.workspace_root)
                except ValueError as exc:
                    yield {"type": "error", "message": str(exc)}
                    return

                async for event in run_workspace_chat_turn(
                    workspace_manager=workspace_manager,
                    workspace_root=ws_root,
                    conversation_id=conv_id,
                    history=history,
                    allow_mutations=bool(body.allow_workspace_mutations),
                    llm_runner=lambda step_msgs: _route_chat_turn(
                        requested_model=body.model,
                        messages=step_msgs,
                        env_map=env_map,
                        gateway_base=gateway_base,
                        master_key=master_key,
                        preferred_provider=body.preferred_provider,
                        preferred_key_index=body.preferred_key_index,
                        temperature=0.2,
                    ),
                ):
                    yield event
                return

            async for event in _route_chat_turn(
                requested_model=body.model,
                messages=history,
                env_map=env_map,
                gateway_base=gateway_base,
                master_key=master_key,
                preferred_provider=body.preferred_provider,
                preferred_key_index=body.preferred_key_index,
                temperature=body.temperature,
            ):
                yield event

        if not body.stream:
            final_event: dict[str, Any] | None = None
            async for event in _run_chat_turn():
                if event["type"] in ("done", "error"):
                    final_event = event
            if final_event is None or final_event["type"] == "error":
                detail = (
                    final_event["message"]
                    if final_event
                    else "Chat completion failed."
                )
                raise HTTPException(status_code=502, detail=detail)
            assistant_msg = chat_store.add_message(
                conv_id,
                role="assistant",
                content=final_event["content"],
                model_requested=body.model,
                model_used=final_event["model_used"],
                provider=final_event["provider"],
                key_label=final_event["key_label"],
                is_fallback=bool(final_event["is_fallback"]),
                latency_ms=float(final_event["latency_ms"]),
                total_tokens=int(final_event["total_tokens"]),
                meta=final_event.get("meta") if isinstance(final_event.get("meta"), dict) else None,
            )
            return {"user_message": user_msg, "assistant_message": assistant_msg}

        async def sse_events():
            yield f"data: {json.dumps({'type': 'user_message', 'message': user_msg})}\n\n"
            async for event in _run_chat_turn():
                if event["type"] == "done":
                    saved = chat_store.add_message(
                        conv_id,
                        role="assistant",
                        content=event["content"],
                        model_requested=body.model,
                        model_used=event["model_used"],
                        provider=event["provider"],
                        key_label=event["key_label"],
                        is_fallback=bool(event["is_fallback"]),
                        latency_ms=float(event["latency_ms"]),
                        total_tokens=int(event["total_tokens"]),
                        meta=event.get("meta") if isinstance(event.get("meta"), dict) else None,
                    )
                    yield f"data: {json.dumps({'type': 'done', 'message': saved})}\n\n"
                else:
                    yield f"data: {json.dumps(event)}\n\n"

        return StreamingResponse(sse_events(), media_type="text/event-stream")

    @app.get("/api/browser/status")
    def api_browser_status() -> dict[str, Any]:
        return browser_manager.status()

    @app.post("/api/browser/navigate")
    async def api_browser_navigate(body: BrowserNavigateBody) -> dict[str, Any]:
        try:
            return await browser_manager.navigate(body.url, headless=body.headless)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @app.post("/api/browser/click")
    async def api_browser_click(body: BrowserClickBody) -> dict[str, Any]:
        try:
            return await browser_manager.click(body.selector)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/api/browser/fill")
    async def api_browser_fill(body: BrowserFillBody) -> dict[str, Any]:
        try:
            return await browser_manager.fill(body.selector, body.value, submit=body.submit)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/api/browser/screenshot")
    async def api_browser_screenshot() -> dict[str, Any]:
        try:
            return await browser_manager.screenshot()
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/api/browser/close")
    async def api_browser_close() -> dict[str, Any]:
        return await browser_manager.close()

    @app.post("/api/browser/task")
    async def api_browser_task(body: BrowserTaskBody) -> dict[str, Any]:
        env_map = _effective_env(env_file)
        gw = gateway.status()
        gateway_base = f"http://{gw['host']}:{gw['port']}" if gw["status"] == "running" else None
        master_key = env_map.get("LITELLM_MASTER_KEY", "").strip()
        try:
            return await run_ai_browser_task(
                browser=browser_manager,
                config_path=cfg_path,
                environ=env_map,
                task=body.task,
                model=body.model,
                start_url=body.start_url,
                headless=body.headless,
                max_steps=body.max_steps,
                gateway_url=gateway_base,
                master_key=master_key,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.get("/api/media/images")
    def api_list_images() -> dict[str, Any]:
        return {"items": media_store.list_assets(kind="image")}

    @app.post("/api/media/images")
    async def api_generate_image(body: ImageGenerateBody) -> dict[str, Any]:
        env_map = _effective_env(env_file)
        try:
            return await generate_image(
                store=media_store,
                media_root=media_root,
                environ=env_map,
                prompt=body.prompt,
                provider=body.provider,
                model=body.model,
                aspect_ratio=body.aspect_ratio,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.get("/api/media/videos")
    def api_list_videos() -> dict[str, Any]:
        return {"items": media_store.list_assets(kind="video")}

    @app.post("/api/media/videos")
    async def api_generate_video(body: VideoGenerateBody) -> dict[str, Any]:
        env_map = _effective_env(env_file)
        try:
            return await start_video_job(
                store=media_store,
                media_root=media_root,
                environ=env_map,
                prompt=body.prompt,
                provider=body.provider,
                model=body.model,
                aspect_ratio=body.aspect_ratio,
                duration_seconds=body.duration_seconds,
                background_tasks=background_tasks,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @app.get("/api/media/jobs/{asset_id}")
    def api_get_media_job(asset_id: str) -> dict[str, Any]:
        item = media_store.get_asset(asset_id)
        if item is None:
            raise HTTPException(status_code=404, detail="Media asset not found.")
        return item

    @app.get("/api/media/files/{folder}/{filename}")
    def api_serve_media_file(folder: str, filename: str) -> FileResponse:
        if folder not in ("browser", "computer", "images", "videos"):
            raise HTTPException(status_code=404, detail="Unknown media folder.")
        if Path(filename).name != filename or filename in ("", ".", ".."):
            raise HTTPException(status_code=400, detail="Invalid filename.")
        target = media_root / folder / filename
        if not target.is_file():
            raise HTTPException(status_code=404, detail="Media file not found.")
        return FileResponse(target)

    # --- Phase 3: Web Chat Bridge, Chrome/Edge Extension & OpenAI Bridge Endpoints ---

    def _require_bridge_companion_auth(
        token_header: str | None,
        origin_header: str | None,
    ) -> None:
        if token_header is not None:
            if not bridge_manager.store.verify_token(token_header):
                raise HTTPException(status_code=401, detail="Invalid bridge pairing token.")
            return
        if origin_header and not re.match(
            r"^(https?://(127\.0\.0\.1|localhost)(:\d+)?|file://.*)$",
            origin_header,
        ):
            raise HTTPException(
                status_code=401,
                detail="Extension requests must include X-SmartCore-Bridge-Token.",
            )

    def _require_v1_auth(
        authorization: str | None,
        bridge_token: str | None,
    ) -> dict[str, str]:
        env_map = _effective_env(env_file)
        master_key = env_map.get("LITELLM_MASTER_KEY", "").strip()
        bearer = ""
        if authorization and authorization.lower().startswith("bearer "):
            bearer = authorization[7:].strip()
        if bearer and master_key and bearer == master_key:
            return env_map
        if bridge_token and bridge_manager.store.verify_token(bridge_token):
            return env_map
        raise HTTPException(status_code=401, detail="Invalid or missing credentials.")

    @app.get("/api/bridge/status")
    def api_bridge_status() -> dict[str, Any]:
        return bridge_manager.status(studio_port=_current_studio_port())

    @app.post("/api/bridge/token/rotate")
    def api_bridge_rotate_token() -> dict[str, Any]:
        token = bridge_manager.store.rotate_token()
        return {"pairing_token": token}

    @app.put("/api/bridge/settings")
    def api_bridge_update_settings(body: BridgeSettingsBody) -> dict[str, Any]:
        patch = body.model_dump(exclude_none=True)
        try:
            bridge_manager.store.update(patch)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return bridge_manager.status(studio_port=_current_studio_port())

    @app.post("/api/bridge/adapters")
    def api_bridge_save_adapter(body: BridgeAdapterBody) -> dict[str, Any]:
        try:
            adapters = bridge_manager.store.save_adapter(body.id, body.model_dump())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"adapters": list(adapters.values())}

    @app.post("/api/bridge/playwright/open")
    async def api_bridge_open_playwright(body: BridgePlaywrightOpenBody) -> dict[str, Any]:
        try:
            return await bridge_manager.open_persistent_session(
                adapter_id=body.adapter_id,
                url=body.url,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @app.post("/api/bridge/playwright/close")
    async def api_bridge_close_playwright() -> dict[str, Any]:
        return await bridge_manager.close_persistent_session()

    @app.post("/api/bridge/tabs/{target_id}/toggle")
    def api_bridge_toggle_tab(target_id: str, body: BridgeTabToggleBody) -> dict[str, Any]:
        try:
            return bridge_manager.toggle_tab(target_id, body.enabled)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.post("/api/bridge/test")
    async def api_bridge_test(body: BridgeTestBody) -> dict[str, Any]:
        prompt = body.prompt.strip()
        if not prompt:
            raise HTTPException(status_code=400, detail="Prompt cannot be empty.")
        final_ev: dict[str, Any] | None = None
        async for ev in bridge_manager.stream_prompt(
            requested_model=body.target_model or "bridge/auto",
            messages=[{"role": "user", "content": prompt}],
        ):
            if ev["type"] in ("done", "error"):
                final_ev = ev
        if final_ev is None or final_ev["type"] == "error":
            detail = final_ev["message"] if final_ev else "Bridge test failed."
            raise HTTPException(status_code=502, detail=detail)
        return final_ev

    @app.post("/api/bridge/companion")
    async def api_bridge_companion(
        body: BridgeCompanionBody,
        x_smartcore_bridge_token: str | None = Header(default=None),
        origin: str | None = Header(default=None),
    ) -> Any:
        _require_bridge_companion_auth(x_smartcore_bridge_token, origin)
        messages = _build_companion_messages(body)
        env_map = _effective_env(env_file)
        gw = gateway.status()
        gateway_base = (
            f"http://{gw['host']}:{gw['port']}" if gw["status"] == "running" else None
        )
        master_key = env_map.get("LITELLM_MASTER_KEY", "").strip()

        conv_id = body.conversation_id
        if body.save_to_chat:
            if not conv_id or chat_store.get_conversation(conv_id) is None:
                title = (
                    (body.page_title or body.prompt or "Browser Companion").strip()[:48]
                )
                conv_id = chat_store.create_conversation(
                    title=title or "Browser Companion", model=body.model
                )["id"]
            snippet_hint = (
                f": {body.selection.strip()[:90]}"
                if body.selection and not body.prompt.strip()
                else ""
            )
            user_prompt_text = (
                body.prompt.strip()
                or f"[{body.mode}] {body.page_title or body.page_url}{snippet_hint}"
            )
            chat_store.add_message(
                conv_id,
                role="user",
                content=user_prompt_text,
                model_requested=body.model,
            )

        if not body.stream:
            final_ev: dict[str, Any] | None = None
            async for ev in _route_chat_turn(
                requested_model=body.model,
                messages=messages,
                env_map=env_map,
                gateway_base=gateway_base,
                master_key=master_key,
                preferred_provider=body.preferred_provider,
            ):
                if ev["type"] in ("done", "error"):
                    final_ev = ev
            if final_ev is None or final_ev["type"] == "error":
                detail = final_ev["message"] if final_ev else "Companion request failed."
                raise HTTPException(status_code=502, detail=detail)
            if body.save_to_chat and conv_id:
                chat_store.add_message(
                    conv_id,
                    role="assistant",
                    content=final_ev["content"],
                    model_requested=body.model,
                    model_used=final_ev["model_used"],
                    provider=final_ev["provider"],
                    key_label=final_ev["key_label"],
                    is_fallback=bool(final_ev["is_fallback"]),
                    latency_ms=float(final_ev["latency_ms"]),
                    total_tokens=int(final_ev["total_tokens"]),
                )
            return {**final_ev, "conversation_id": conv_id}

        async def sse_companion():
            async for ev in _route_chat_turn(
                requested_model=body.model,
                messages=messages,
                env_map=env_map,
                gateway_base=gateway_base,
                master_key=master_key,
                preferred_provider=body.preferred_provider,
            ):
                if ev["type"] == "done":
                    if body.save_to_chat and conv_id:
                        chat_store.add_message(
                            conv_id,
                            role="assistant",
                            content=ev["content"],
                            model_requested=body.model,
                            model_used=ev["model_used"],
                            provider=ev["provider"],
                            key_label=ev["key_label"],
                            is_fallback=bool(ev["is_fallback"]),
                            latency_ms=float(ev["latency_ms"]),
                            total_tokens=int(ev["total_tokens"]),
                        )
                    yield f"data: {json.dumps({**ev, 'conversation_id': conv_id})}\n\n"
                else:
                    yield f"data: {json.dumps(ev)}\n\n"

        return StreamingResponse(sse_companion(), media_type="text/event-stream")

    @app.get("/api/bridge/extension.zip")
    def api_bridge_extension_zip() -> Response:
        ext_dir = get_extension_dir(project_root)
        if not (ext_dir / "manifest.json").is_file():
            raise HTTPException(status_code=404, detail="Extension bundle directory not found.")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for item in sorted(ext_dir.rglob("*")):
                if item.is_file():
                    zf.write(item, arcname=f"smartcore-extension/{item.relative_to(ext_dir).as_posix()}")
        return Response(
            content=buf.getvalue(),
            media_type="application/zip",
            headers={"Content-Disposition": 'attachment; filename="smartcore-extension.zip"'},
        )

    # --- Phase 4: Local Workspace Folder Explorer & Human-Approved Agent ---

    @app.get("/api/workspace/recent")
    def api_workspace_recent() -> dict[str, Any]:
        return {"recent_folders": workspace_manager.recent_folders()}

    @app.post("/api/workspace/open")
    def api_workspace_open(body: WorkspaceOpenBody) -> dict[str, Any]:
        try:
            return workspace_manager.register_folder(body.path)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/workspace/tree")
    def api_workspace_tree(path: str, subpath: str = ".") -> dict[str, Any]:
        try:
            root = validate_workspace_root(path)
            return list_workspace_tree(root, subpath=subpath)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/workspace/file")
    def api_workspace_file(root: str, path: str, start_line: int = 1, end_line: int = 250) -> dict[str, Any]:
        try:
            ws_root = validate_workspace_root(root)
            return read_workspace_file(ws_root, path, start_line=start_line, end_line=end_line)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/workspace/actions")
    def api_workspace_actions(conversation_id: str | None = None) -> dict[str, Any]:
        return {"actions": workspace_manager.list_actions(conversation_id=conversation_id)}

    @app.post("/api/workspace/actions/{action_id}/approve")
    async def api_workspace_approve(action_id: str) -> dict[str, Any]:
        try:
            return await workspace_manager.approve_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/workspace/actions/{action_id}/reject")
    def api_workspace_reject(action_id: str) -> dict[str, Any]:
        try:
            return workspace_manager.reject_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    # --- Phase 5: Local OS, Terminal & Computer Use Control ---

    @app.get("/api/computer/status")
    async def api_computer_status() -> dict[str, Any]:
        sys_info, processes = await asyncio.gather(
            asyncio.to_thread(get_system_info),
            asyncio.to_thread(list_processes, 25),
        )
        comp_dir = media_root / "computer"
        last_snap = ""
        if comp_dir.is_dir():
            snaps = sorted(comp_dir.glob("screen_*.png"), key=lambda p: p.stat().st_mtime, reverse=True)
            if snaps:
                last_snap = f"/api/media/files/computer/{snaps[0].name}"
        return {
            "system": sys_info,
            "processes": processes,
            "quick_apps": list(QUICK_APPS.values()),
            "actions": computer_manager.list_actions(limit=30),
            "last_screenshot_url": last_snap,
        }

    @app.get("/api/computer/dir")
    async def api_computer_dir(path: str | None = None) -> dict[str, Any]:
        try:
            return await asyncio.to_thread(list_os_directory, path)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/computer/screenshot")
    async def api_computer_screenshot() -> dict[str, Any]:
        try:
            return await asyncio.to_thread(capture_screen, media_root)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @app.post("/api/computer/terminal")
    async def api_computer_terminal(body: ComputerTerminalBody) -> dict[str, Any]:
        try:
            return await computer_manager.execute_direct(
                tool_name="run_terminal",
                args={
                    "command": body.command,
                    "cwd": body.cwd,
                    "timeout_s": body.timeout_s,
                },
                reason="Direct Computer Console terminal execution",
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/computer/launch")
    async def api_computer_launch(body: ComputerLaunchBody) -> dict[str, Any]:
        try:
            return await computer_manager.execute_direct(
                tool_name="open_app",
                args={"app": body.app, "path": body.path, "url": body.url},
                reason="Direct Computer Console app/target launch",
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/computer/mouse")
    async def api_computer_mouse(body: ComputerMouseBody) -> dict[str, Any]:
        try:
            return await computer_manager.execute_direct(
                tool_name="mouse_action",
                args={
                    "action": body.action,
                    "x": body.x,
                    "y": body.y,
                    "button": body.button,
                    "scroll_delta": body.scroll_delta,
                },
                reason="Direct Computer Console pointer control",
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/computer/keyboard")
    async def api_computer_keyboard(body: ComputerKeyboardBody) -> dict[str, Any]:
        try:
            return await computer_manager.execute_direct(
                tool_name="keyboard_action",
                args={"text": body.text, "keys": body.keys},
                reason="Direct Computer Console keyboard input",
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/computer/actions")
    def api_computer_actions(conversation_id: str | None = None) -> dict[str, Any]:
        return {"actions": computer_manager.list_actions(conversation_id=conversation_id)}

    @app.post("/api/computer/actions/{action_id}/approve")
    async def api_computer_approve(action_id: str) -> dict[str, Any]:
        try:
            return await computer_manager.approve_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/computer/actions/{action_id}/reject")
    def api_computer_reject(action_id: str) -> dict[str, Any]:
        try:
            return computer_manager.reject_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.websocket("/api/bridge/ws")
    async def api_bridge_ws(websocket: WebSocket) -> None:
        token = websocket.query_params.get("token") or websocket.headers.get(
            "x-smartcore-bridge-token"
        )
        if not bridge_manager.store.verify_token(token):
            await websocket.close(code=4401)
            return
        await websocket.accept()
        conn_id = uuid.uuid4().hex[:10]
        await bridge_manager.register_connection(conn_id, websocket)
        try:
            while True:
                data = await websocket.receive_json()
                if isinstance(data, dict):
                    bridge_manager.handle_ws_message(conn_id, data)
        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            await bridge_manager.unregister_connection(conn_id)

    @app.get("/v1/models")
    def studio_v1_models(
        authorization: str | None = Header(default=None),
        x_smartcore_bridge_token: str | None = Header(default=None),
    ) -> dict[str, Any]:
        _require_v1_auth(authorization, x_smartcore_bridge_token)
        config = read_config(cfg_path)
        seen: list[str] = []
        for dep in config.get("model_list", []):
            if isinstance(dep, dict) and dep.get("model_name"):
                name = str(dep["model_name"])
                if name not in seen:
                    seen.append(name)
        for bm in bridge_manager.get_available_bridge_models():
            if bm not in seen:
                seen.append(bm)
        return {
            "object": "list",
            "data": [{"id": m, "object": "model", "owned_by": "smartcore"} for m in seen],
        }

    @app.post("/v1/chat/completions")
    async def studio_v1_chat_completions(
        request: Request,
        authorization: str | None = Header(default=None),
        x_smartcore_bridge_token: str | None = Header(default=None),
    ) -> Any:
        env_map = _require_v1_auth(authorization, x_smartcore_bridge_token)
        body = await request.json()
        model = str(body.get("model") or "smart-core")
        messages = body.get("messages") or []
        temperature = float(body.get("temperature", 0.7))
        stream = bool(body.get("stream", False))
        gw = gateway.status()
        gateway_base = (
            f"http://{gw['host']}:{gw['port']}" if gw["status"] == "running" else None
        )
        master_key = env_map.get("LITELLM_MASTER_KEY", "").strip()
        event_stream = _route_chat_turn(
            requested_model=model,
            messages=messages,
            env_map=env_map,
            gateway_base=gateway_base,
            master_key=master_key,
            temperature=temperature,
        )
        return await _openai_completions_response(
            event_stream=event_stream,
            requested_model=model,
            stream=stream,
        )

    if ui_dist_dir.is_dir():
        assets_dir = ui_dist_dir / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

        @app.get("/")
        def serve_index() -> FileResponse:
            return FileResponse(ui_dist_dir / "index.html")

    return app


async def _openai_completions_response(
    *,
    event_stream: Any,
    requested_model: str,
    stream: bool,
) -> Any:
    """Format an internal SmartCore completion stream into OpenAI SSE or JSON."""
    from fastapi.responses import JSONResponse, StreamingResponse

    if stream:
        async def sse_proxy():
            emitted_text = ""
            async for event in event_stream:
                etype = event["type"]
                if etype in ("delta", "replace"):
                    if etype == "delta":
                        delta_piece = str(event.get("content") or "")
                    else:
                        replaced = str(event.get("content") or "")
                        if not replaced:
                            delta_piece = ""
                        elif not emitted_text:
                            delta_piece = replaced
                        elif replaced.startswith(emitted_text):
                            delta_piece = replaced[len(emitted_text) :]
                        elif replaced in emitted_text:
                            delta_piece = ""
                        else:
                            overlap = 0
                            max_k = min(len(emitted_text), len(replaced))
                            for k in range(max_k, 0, -1):
                                if emitted_text.endswith(replaced[:k]):
                                    overlap = k
                                    break
                            delta_piece = replaced[overlap:] if overlap > 0 else replaced
                    if not delta_piece:
                        continue
                    emitted_text += delta_piece
                    chunk = {
                        "id": "chatcmpl-smartcore",
                        "object": "chat.completion.chunk",
                        "model": requested_model,
                        "choices": [
                            {
                                "index": 0,
                                "delta": {"content": delta_piece},
                                "finish_reason": None,
                            }
                        ],
                    }
                    yield f"data: {json.dumps(chunk)}\n\n"
                elif etype == "done":
                    end_chunk = {
                        "id": "chatcmpl-smartcore",
                        "object": "chat.completion.chunk",
                        "model": event["model_used"],
                        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                    }
                    yield f"data: {json.dumps(end_chunk)}\n\n"
                    yield "data: [DONE]\n\n"
                elif etype == "error":
                    yield f"data: {json.dumps({'error': {'message': event['message']}})}\n\n"

        return StreamingResponse(sse_proxy(), media_type="text/event-stream")

    final_event: dict[str, Any] | None = None
    async for event in event_stream:
        if event["type"] in ("done", "error"):
            final_event = event

    if final_event is None or final_event["type"] == "error":
        msg = final_event["message"] if final_event else "Upstream providers failed."
        return JSONResponse(status_code=502, content={"error": {"message": msg}})

    return {
        "id": "chatcmpl-smartcore",
        "object": "chat.completion",
        "model": final_event["model_used"],
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": final_event["content"]},
                "finish_reason": "stop",
            }
        ],
        "usage": {"total_tokens": final_event["total_tokens"]},
    }


def create_gateway_app(
    *,
    project_root: Path = PROJECT_ROOT,
    config_path: Path | None = None,
    env_path: Path | None = None,
    stats_db_path: Path | None = None,
) -> Any:
    """Create a lightweight built-in OpenAI-compatible gateway app when LiteLLM CLI is absent."""
    from fastapi import FastAPI, HTTPException
    from fastapi.responses import JSONResponse, StreamingResponse

    cfg_path = config_path or (project_root / "config.yaml")
    env_file = env_path or (project_root / ".env")
    stats_logger = SmartCoreMetricsLogger(db_path=stats_db_path)

    gw_app = FastAPI(title="SmartCore Built-in OpenAI Gateway", version="2.0.0")

    def _require_master_key(authorization: str | None) -> dict[str, str]:
        env_map = _effective_env(env_file)
        master_key = env_map.get("LITELLM_MASTER_KEY", "").strip()
        token = ""
        if authorization and authorization.lower().startswith("bearer "):
            token = authorization[7:].strip()
        if not master_key or token != master_key:
            raise HTTPException(status_code=401, detail="Invalid or missing master key.")
        return env_map

    @gw_app.get("/health/liveliness")
    def liveliness() -> dict[str, str]:
        return {"status": "alive"}

    @gw_app.get("/v1/models")
    def list_models(authorization: str | None = Header(default=None)) -> dict[str, Any]:
        _require_master_key(authorization)
        config = read_config(cfg_path)
        seen: list[str] = []
        for dep in config.get("model_list", []):
            if isinstance(dep, dict) and dep.get("model_name"):
                name = str(dep["model_name"])
                if name not in seen:
                    seen.append(name)
        studio_url = os.environ.get("SMARTCORE_STUDIO_URL", "").strip().rstrip("/")
        if studio_url:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            try:
                req = urllib.request.Request(
                    f"{studio_url}/v1/models",
                    headers={"Authorization": authorization or ""},
                )
                with opener.open(req, timeout=1.5) as resp:
                    if resp.status == 200:
                        data = json.loads(resp.read().decode("utf-8"))
                        for item in data.get("data", []):
                            mid = str(item.get("id") or "")
                            if mid.startswith("bridge/") and mid not in seen:
                                seen.append(mid)
            except Exception:
                pass
        return {
            "object": "list",
            "data": [{"id": m, "object": "model", "owned_by": "smartcore"} for m in seen],
        }

    @gw_app.post("/v1/chat/completions")
    async def chat_completions(
        request: Request,
        authorization: str | None = Header(default=None),
    ) -> Any:
        env_map = _require_master_key(authorization)
        body = await request.json()
        model = str(body.get("model") or "smart-core")
        messages = body.get("messages") or []
        temperature = float(body.get("temperature", 0.7))
        stream = bool(body.get("stream", False))

        studio_url = os.environ.get("SMARTCORE_STUDIO_URL", "").strip().rstrip("/")
        if model.startswith("bridge/") and studio_url:
            import httpx

            headers = {
                "Authorization": authorization or "",
                "Content-Type": "application/json",
            }
            if stream:
                async def relay_sse():
                    async with httpx.AsyncClient(
                        timeout=httpx.Timeout(120.0, connect=5.0),
                        trust_env=False,
                    ) as client:
                        async with client.stream(
                            "POST",
                            f"{studio_url}/v1/chat/completions",
                            headers=headers,
                            json=body,
                        ) as resp:
                            async for chunk in resp.aiter_bytes():
                                yield chunk

                return StreamingResponse(relay_sse(), media_type="text/event-stream")

            async with httpx.AsyncClient(
                timeout=httpx.Timeout(120.0, connect=5.0),
                trust_env=False,
            ) as client:
                resp = await client.post(
                    f"{studio_url}/v1/chat/completions",
                    headers=headers,
                    json=body,
                )
                return JSONResponse(status_code=resp.status_code, content=resp.json())

        event_stream = stream_chat_completion(
            config_path=cfg_path,
            environ=env_map,
            messages=messages,
            requested_model=model,
            temperature=temperature,
            stats_logger=stats_logger,
        )
        return await _openai_completions_response(
            event_stream=event_stream,
            requested_model=model,
            stream=stream,
        )

    return gw_app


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
