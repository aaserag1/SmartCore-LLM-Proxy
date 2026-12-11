"""Conversation, chat streaming, and tool-routing API endpoints."""

import json
import re
from pathlib import Path
from typing import Any, Callable

from browser_agent import run_ai_browser_task
from chat_engine import ChatStore
from computer_agent import ComputerUseManager, run_computer_chat_turn
from media_studio import MediaStore, generate_image
from studio_models import ChatCreateBody, ChatMessageBody
from studio_runtime import GatewayProcessManager, effective_env as _effective_env
from workspace_agent import WorkspaceManager, run_workspace_chat_turn, validate_workspace_root


def create_chat_router(
    chat_store: ChatStore,
    *,
    gateway: GatewayProcessManager,
    browser_manager: Any,
    media_store: MediaStore,
    computer_manager: ComputerUseManager,
    workspace_manager: WorkspaceManager,
    cfg_path: Path,
    env_file: Path,
    media_root: Path,
    _route_chat_turn: Callable[..., Any],
) -> Any:
    from fastapi import APIRouter, HTTPException
    from fastapi.responses import StreamingResponse

    router = APIRouter()

    @router.get("/api/chats")
    def api_list_chats() -> dict[str, Any]:
        return {"conversations": chat_store.list_conversations()}

    @router.post("/api/chats")
    def api_create_chat(body: ChatCreateBody | None = None) -> dict[str, Any]:
        payload = body or ChatCreateBody()
        return chat_store.create_conversation(title=payload.title, model=payload.model)

    @router.get("/api/chats/{conv_id}")
    def api_get_chat(conv_id: str) -> dict[str, Any]:
        conv = chat_store.get_conversation(conv_id)
        if conv is None:
            raise HTTPException(status_code=404, detail="Conversation not found.")
        return conv

    @router.delete("/api/chats/{conv_id}")
    def api_delete_chat(conv_id: str) -> dict[str, Any]:
        if not chat_store.delete_conversation(conv_id):
            raise HTTPException(status_code=404, detail="Conversation not found.")
        return {"ok": True}

    @router.post("/api/chats/{conv_id}/messages")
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
                # The chat override may be a text-only provider (deepseek, groq,
                # web bridge...); only pass it through if it can make images.
                chat_provider = (body.preferred_provider or "").strip().lower()
                image_provider = (
                    chat_provider if chat_provider in {"gemini", "openai", "fal"} else "auto"
                )
                try:
                    asset = await generate_image(
                        store=media_store,
                        media_root=media_root,
                        environ=env_map,
                        prompt=prompt_text,
                        provider=image_provider,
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

    return router
