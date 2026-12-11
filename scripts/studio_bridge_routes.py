"""Browser bridge, extension, websocket, and OpenAI-compatible Studio routes."""

import io
import json
import re
import secrets
import uuid
import zipfile
from pathlib import Path
from typing import Any, Callable

from chat_engine import ChatStore
from check_config import read_config
from studio_gateway_api import openai_completions_response as _openai_completions_response
from studio_models import (
    BridgeAdapterBody,
    BridgeCompanionBody,
    BridgePlaywrightOpenBody,
    BridgeSettingsBody,
    BridgeTabToggleBody,
    BridgeTestBody,
)
from studio_runtime import (
    GatewayProcessManager,
    current_studio_port as _current_studio_port,
    effective_env as _effective_env,
)
from web_bridge import WebBridgeManager, get_extension_dir


def create_bridge_router(
    bridge_manager: WebBridgeManager,
    *,
    gateway: GatewayProcessManager,
    chat_store: ChatStore,
    project_root: Path,
    cfg_path: Path,
    env_file: Path,
    _build_companion_messages: Callable[[BridgeCompanionBody], list[dict[str, str]]],
    _route_chat_turn: Callable[..., Any],
    verify_studio_token: Callable[[Any], bool] | None = None,
) -> Any:
    from fastapi import APIRouter, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
    from fastapi.responses import Response, StreamingResponse

    router = APIRouter()

    # --- Phase 3: Web Chat Bridge, Chrome/Edge Extension & OpenAI Bridge Endpoints ---

    def _require_bridge_companion_auth(
        token_header: str | None,
        request: Request,
    ) -> None:
        if token_header is not None:
            if not bridge_manager.store.verify_token(token_header):
                raise HTTPException(status_code=401, detail="Invalid bridge pairing token.")
            return
        origin = request.headers.get("origin")
        if origin and not re.match(
            r"^(https?://(127\.0\.0\.1|localhost)(:\d+)?|file://.*)$",
            origin,
        ):
            # Extension (and any other non-local-UI) callers must pair; a leaked
            # Studio cookie alone is not enough from those origins.
            raise HTTPException(
                status_code=401,
                detail="Extension requests must include X-SmartCore-Bridge-Token.",
            )
        if verify_studio_token is not None and verify_studio_token(request):
            return
        raise HTTPException(
            status_code=401,
            detail="Bridge requests must include a valid pairing token or Studio session.",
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
        if bearer and master_key and secrets.compare_digest(bearer, master_key):
            return env_map
        if bridge_token and bridge_manager.store.verify_token(bridge_token):
            return env_map
        raise HTTPException(status_code=401, detail="Invalid or missing credentials.")

    @router.get("/api/bridge/status")
    def api_bridge_status() -> dict[str, Any]:
        return bridge_manager.status(studio_port=_current_studio_port())

    @router.post("/api/bridge/token/rotate")
    def api_bridge_rotate_token() -> dict[str, Any]:
        token = bridge_manager.store.rotate_token()
        return {"pairing_token": token}

    @router.put("/api/bridge/settings")
    def api_bridge_update_settings(body: BridgeSettingsBody) -> dict[str, Any]:
        patch = body.model_dump(exclude_none=True)
        try:
            bridge_manager.store.update(patch)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return bridge_manager.status(studio_port=_current_studio_port())

    @router.post("/api/bridge/adapters")
    def api_bridge_save_adapter(body: BridgeAdapterBody) -> dict[str, Any]:
        try:
            adapters = bridge_manager.store.save_adapter(body.id, body.model_dump(exclude_none=True))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"adapters": list(adapters.values())}

    @router.post("/api/bridge/playwright/open")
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

    @router.post("/api/bridge/playwright/close")
    async def api_bridge_close_playwright() -> dict[str, Any]:
        return await bridge_manager.close_persistent_session()

    @router.post("/api/bridge/tabs/{target_id}/toggle")
    async def api_bridge_toggle_tab(target_id: str, body: BridgeTabToggleBody) -> dict[str, Any]:
        try:
            return await bridge_manager.toggle_tab(target_id, body.enabled)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @router.post("/api/bridge/test")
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

    @router.post("/api/bridge/companion")
    async def api_bridge_companion(
        body: BridgeCompanionBody,
        request: Request,
        x_smartcore_bridge_token: str | None = Header(default=None),
    ) -> Any:
        _require_bridge_companion_auth(x_smartcore_bridge_token, request)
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

    @router.get("/api/bridge/extension.zip")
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

    @router.websocket("/api/bridge/ws")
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

    @router.get("/v1/models")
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

    @router.post("/v1/chat/completions")
    async def studio_v1_chat_completions(
        request: Request,
        authorization: str | None = Header(default=None),
        x_smartcore_bridge_token: str | None = Header(default=None),
    ) -> Any:
        env_map = _require_v1_auth(authorization, x_smartcore_bridge_token)
        body = await request.json()
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Request body must be a JSON object.")
        model = str(body.get("model") or "smart-core")
        messages = body.get("messages") or []
        if not isinstance(messages, list):
            raise HTTPException(status_code=400, detail="'messages' must be a list.")
        raw_temp = body.get("temperature")
        try:
            temperature = float(0.7 if raw_temp is None else raw_temp)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail="'temperature' must be a number.") from exc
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

    return router
