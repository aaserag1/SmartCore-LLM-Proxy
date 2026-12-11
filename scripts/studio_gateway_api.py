"""OpenAI-compatible response formatting and built-in gateway app."""

import json
import os
from pathlib import Path
import secrets
from typing import Any
import urllib.request

from chat_engine import stream_chat_completion
from check_config import read_config
from metrics_callback import SmartCoreMetricsLogger
from studio_runtime import effective_env as _effective_env

PROJECT_ROOT = Path(__file__).resolve().parent.parent


async def openai_completions_response(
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
                            # Empty replace = chat_engine failed over mid-response.
                            # OpenAI SSE cannot retract sent text, so mark the
                            # boundary explicitly instead of silently concatenating
                            # the failed attempt with the fallback's full answer.
                            if emitted_text:
                                emitted_text = ""
                                delta_piece = (
                                    "\n\n[SmartCore: upstream failed mid-response; "
                                    "restarting with fallback provider]\n\n"
                                )
                                notice = {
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
                                yield f"data: {json.dumps(notice)}\n\n"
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
    from fastapi import FastAPI, Header, HTTPException, Request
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
        if not master_key or not secrets.compare_digest(token, master_key):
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

        studio_url = os.environ.get("SMARTCORE_STUDIO_URL", "").strip().rstrip("/")
        if model.startswith("bridge/") and studio_url:
            import httpx

            headers = {
                "Authorization": authorization or "",
                "Content-Type": "application/json",
            }
            if stream:
                async def relay_sse():
                    try:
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
                                if resp.status_code >= 400:
                                    err_body = (await resp.aread()).decode("utf-8", errors="replace")[:300]
                                    yield f"data: {json.dumps({'error': {'message': err_body or f'Studio HTTP {resp.status_code}'}})}\n\n"
                                    return
                                async for chunk in resp.aiter_bytes():
                                    yield chunk
                    except httpx.HTTPError as exc:
                        yield f"data: {json.dumps({'error': {'message': str(exc)}})}\n\n"

                return StreamingResponse(relay_sse(), media_type="text/event-stream")

            try:
                async with httpx.AsyncClient(
                    timeout=httpx.Timeout(120.0, connect=5.0),
                    trust_env=False,
                ) as client:
                    resp = await client.post(
                        f"{studio_url}/v1/chat/completions",
                        headers=headers,
                        json=body,
                    )
                try:
                    content = resp.json()
                except ValueError:
                    content = {"error": {"message": resp.text or f"Studio HTTP {resp.status_code}"}}
                return JSONResponse(status_code=resp.status_code, content=content)
            except httpx.HTTPError as exc:
                return JSONResponse(
                    status_code=502,
                    content={"error": {"message": f"Failed to reach SmartCore Studio bridge: {exc}"}},
                )

        event_stream = stream_chat_completion(
            config_path=cfg_path,
            environ=env_map,
            messages=messages,
            requested_model=model,
            temperature=temperature,
            stats_logger=stats_logger,
        )
        return await openai_completions_response(
            event_stream=event_stream,
            requested_model=model,
            stream=stream,
        )

    return gw_app


