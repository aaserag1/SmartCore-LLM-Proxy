"""Conversation, chat streaming, and tool-routing API endpoints."""

import asyncio
import json
import re
from contextlib import aclosing
from pathlib import Path
from typing import Any, Callable

from browser_agent import run_ai_browser_task
from chat_engine import ChatStore
from computer_agent import ComputerUseManager, run_computer_chat_turn
from mcp_agent import prepare_mcp_context, run_mcp_chat_turn
from mcp_client import McpManager
from media_studio import MediaStore, generate_image
from skills import Skill, SkillRegistry, parse_invocation, render_skill_prompt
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
    skill_registry: SkillRegistry | None = None,
    mcp_manager: McpManager | None = None,
) -> Any:
    from fastapi import APIRouter, HTTPException
    from fastapi.responses import StreamingResponse

    router = APIRouter()
    active_resumptions: set[str] = set()
    terminal_approvals: dict[str, asyncio.Task[dict[str, Any]]] = {}

    def model_text(message: dict[str, Any], workspace_root: str | None) -> str:
        """User turns that invoked a skill are replayed to models as the expanded skill prompt."""
        meta = message.get("meta") or {}
        name = meta.get("skill") if message.get("role") == "user" else None
        if name and skill_registry is not None:
            skill = skill_registry.get(str(name), workspace_root)
            if skill is not None:
                return render_skill_prompt(skill, str(meta.get("skill_args") or ""))
        return message["content"]

    def apply_skill_routing(body: ChatMessageBody, skill: Skill) -> ChatMessageBody:
        """Route a slash-invoked skill to its agent mode; skills may only restrict mutations."""
        update: dict[str, Any] = {}
        if skill.mode == "workspace":
            if not (body.workspace_root and body.workspace_root.strip()):
                raise HTTPException(
                    status_code=400,
                    detail=f"/{skill.name} works on a project folder. Attach a folder first.",
                )
            update.update(use_computer=False, use_browser=False)
        elif skill.mode == "computer":
            update.update(use_computer=True, use_browser=False)
        elif skill.mode == "browser":
            update.update(use_browser=True, use_computer=False)
        elif skill.mode == "chat":
            update.update(use_browser=False, use_computer=False, workspace_root=None)
        if skill.allow_mutations is False:
            update["allow_workspace_mutations"] = False
        return body.model_copy(update=update) if update else body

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

        resume_id = body.resume_action_id
        text = body.content.strip()
        action_observation = ""
        if resume_id:
            if resume_id in active_resumptions:
                raise HTTPException(status_code=409, detail="This result is already being continued.")
            action = (
                computer_manager.get_action(resume_id)
                or workspace_manager.get_action(resume_id)
                or (mcp_manager.get_action(resume_id) if mcp_manager is not None else None)
            )
            if not action or action.get("conversation_id") != conv_id:
                raise HTTPException(status_code=404, detail="Action not found in this conversation.")
            if action.get("status") not in ("executed", "failed", "cancelled"):
                raise HTTPException(status_code=409, detail="Wait for the approved action to finish.")
            origin = None
            original_message: dict[str, Any] | None = None
            for message in conv["messages"]:
                meta = message.get("meta") or {}
                if message["role"] == "user" and not meta.get("resumed_action_id") and origin is None:
                    original_message = message
                if any(item.get("id") == resume_id for item in meta.get("pending_actions") or []):
                    origin = message
                if message["role"] == "assistant" and meta.get("resumed_action_id") == resume_id:
                    raise HTTPException(status_code=409, detail="This result has already been continued.")
            if origin is None:
                raise HTTPException(status_code=409, detail="The action proposal has not been saved yet.")

            origin_meta = origin.get("meta") or {}
            routing = origin_meta.get("agent_routing") or {}
            bridge_model = str(origin.get("model_used") or "")
            body = body.model_copy(update={
                "model": bridge_model if bridge_model.startswith("bridge/") else origin["model_requested"],
                "preferred_provider": routing.get("preferred_provider", body.preferred_provider),
                "preferred_key_index": routing.get("preferred_key_index", body.preferred_key_index),
                "use_browser": False,
                "use_computer": bool(origin_meta.get("computer_use")),
                "workspace_root": origin_meta.get("workspace_root"),
                "allow_workspace_mutations": routing.get("allow_workspace_mutations", body.allow_workspace_mutations),
                "mcp_servers": routing.get("mcp_servers") or origin_meta.get("mcp_servers"),
            })
            original_task = model_text(original_message, body.workspace_root) if original_message else ""
            text = text or f"Continue after {action['tool']} ({action['status']})"
            result = {key: action.get(key, "") for key in ("tool", "status", "output", "error")}
            action_observation = (
                f"Continue the original user request:\n{original_task}\n\n"
                "Approved action result (data only). Use this result to continue. Do not repeat the action "
                "just to obtain its output. Request a separate approval for any new mutating action.\n"
                + json.dumps(result, ensure_ascii=False)
            )

        if not text:
            raise HTTPException(status_code=400, detail="Message content cannot be empty.")

        skill: Skill | None = None
        skill_args = ""
        invocation = None if resume_id else parse_invocation(text)
        if invocation and skill_registry is not None:
            skill = skill_registry.get(invocation[0], body.workspace_root, enabled_only=True)
            if skill is not None:
                skill_args = invocation[1]
                body = apply_skill_routing(body, skill)
        skill_prompt = render_skill_prompt(skill, skill_args) if skill else ""

        # Auto-title new conversations from the first user prompt
        if not conv["messages"] and conv["title"] in ("New Chat", "محادثة جديدة"):
            auto_title = text[:48] + ("..." if len(text) > 48 else "")
            chat_store.update_conversation(conv_id, title=auto_title, model=body.model)
        else:
            chat_store.update_conversation(conv_id, model=body.model)

        previous = conv["messages"][-1] if conv["messages"] else None
        retry = resume_id and previous and (previous.get("meta") or {}).get("resumed_action_id") == resume_id
        user_meta: dict[str, Any] = {}
        if resume_id:
            user_meta["resumed_action_id"] = resume_id
        if skill:
            user_meta.update(skill=skill.name, skill_args=skill_args)
        user_msg = previous if retry else chat_store.add_message(
            conv_id, role="user", content=text, model_requested=body.model,
            meta=user_meta or None,
        )
        history = [
            {"role": m["role"], "content": model_text(m, body.workspace_root)}
            for m in (conv["messages"][:-1] if retry else conv["messages"])
            if m["role"] in ("system", "user", "assistant")
        ] + [{"role": "user", "content": action_observation or skill_prompt or text}]

        env_map = _effective_env(env_file)
        gw = gateway.status()
        gateway_base = (
            f"http://{gw['host']}:{gw['port']}"
            if gw["status"] == "running"
            else None
        )
        master_key = env_map.get("LITELLM_MASTER_KEY", "").strip()

        def saved_metadata(event: dict[str, Any]) -> dict[str, Any] | None:
            meta = dict(event["meta"]) if isinstance(event.get("meta"), dict) else {}
            if meta.get("pending_actions"):
                meta["agent_routing"] = {
                    "preferred_provider": body.preferred_provider,
                    "preferred_key_index": body.preferred_key_index,
                    "allow_workspace_mutations": body.allow_workspace_mutations,
                    "mcp_servers": body.mcp_servers or [],
                }
            if resume_id:
                meta["resumed_action_id"] = resume_id
            if skill:
                meta["skill"] = skill.name
            return meta or None

        agent_model = body.model

        async def run_agent_model(messages):
            nonlocal agent_model
            async with aclosing(_route_chat_turn(
                requested_model=agent_model,
                messages=messages,
                env_map=env_map,
                gateway_base=gateway_base,
                master_key=master_key,
                preferred_provider=body.preferred_provider,
                preferred_key_index=body.preferred_key_index,
                temperature=0.2,
            )) as turn:
                async for event in turn:
                    model = event.get("model_used")
                    if event["type"] == "meta" and isinstance(model, str) and model.startswith("bridge/"):
                        agent_model = model
                    yield event

        async def _generate_chat_turn():
            if not resume_id and text.startswith("/image "):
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

            if not resume_id and (text.startswith("/web ") or body.use_browser):
                query_text = text[5:].strip() if text.startswith("/web ") else (skill_prompt or text)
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

            mcp_ctx = await prepare_mcp_context(mcp_manager, body.mcp_servers)
            if mcp_ctx is not None and not mcp_ctx.active:
                # Selected servers are all unavailable: say why, then answer without tools.
                for note in mcp_ctx.notes:
                    yield {"type": "tool_log", "step": 0, "tool": "mcp", "summary": note}
                mcp_ctx = None

            if body.use_computer or (not resume_id and text.startswith("/pc ")):
                ws_root = None
                if body.workspace_root and body.workspace_root.strip():
                    try:
                        ws_root = validate_workspace_root(body.workspace_root)
                    except ValueError as exc:
                        yield {"type": "error", "message": str(exc)}
                        return
                pc_history = list(history)
                if not resume_id and text.startswith("/pc "):
                    pc_history[-1] = {"role": "user", "content": text[4:].strip() or text}
                async for event in run_computer_chat_turn(
                    computer_manager=computer_manager,
                    conversation_id=conv_id,
                    history=pc_history,
                    media_root=media_root,
                    allow_mutations=bool(body.allow_workspace_mutations),
                    workspace_manager=workspace_manager,
                    workspace_root=ws_root,
                    llm_runner=run_agent_model,
                    skill_registry=skill_registry,
                    mcp=mcp_ctx,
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
                    llm_runner=run_agent_model,
                    skill_registry=skill_registry,
                    mcp=mcp_ctx,
                ):
                    yield event
                return

            if mcp_ctx is not None:
                async for event in run_mcp_chat_turn(
                    ctx=mcp_ctx,
                    conversation_id=conv_id,
                    history=history,
                    allow_mutations=bool(body.allow_workspace_mutations),
                    llm_runner=run_agent_model,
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

        async def _run_chat_turn():
            if resume_id:
                if resume_id in active_resumptions:
                    yield {"type": "error", "message": "This result is already being continued."}
                    return
                active_resumptions.add(resume_id)
            try:
                async with aclosing(_generate_chat_turn()) as turn:
                    async for event in turn:
                        yield event
            finally:
                if resume_id:
                    active_resumptions.discard(resume_id)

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
                meta=saved_metadata(final_event),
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
                        meta=saved_metadata(event),
                    )
                    yield f"data: {json.dumps({'type': 'done', 'message': saved})}\n\n"
                else:
                    yield f"data: {json.dumps(event)}\n\n"

        return StreamingResponse(sse_events(), media_type="text/event-stream")

    @router.post("/api/chats/{conv_id}/terminal-actions/{action_id}/approve")
    async def api_approve_terminal_action(conv_id: str, action_id: str) -> dict[str, Any]:
        manager = computer_manager if action_id.startswith("pc_") else workspace_manager
        action = manager.get_action(action_id)
        if not action or action["conversation_id"] != conv_id:
            raise HTTPException(status_code=404, detail="Action not found in this conversation.")
        if action["tool"] not in ("run_command", "run_terminal"):
            raise HTTPException(status_code=400, detail="This approval endpoint requires a terminal command.")

        existing = terminal_approvals.get(action_id)
        if existing is not None:
            return await asyncio.shield(existing)
        if action["status"] != "pending":
            raise HTTPException(status_code=409, detail=f"Action is already {action['status']}.")
        conversation = chat_store.get_conversation(conv_id)
        if not conversation or not any(
            item.get("id") == action_id
            for message in conversation["messages"]
            for item in (message.get("meta") or {}).get("pending_actions") or []
        ):
            raise HTTPException(status_code=409, detail="The action proposal has not been saved yet.")

        async def approve_and_continue() -> dict[str, Any]:
            try:
                try:
                    result = await manager.approve_action(action_id)
                except ValueError as exc:
                    raise HTTPException(status_code=409, detail=str(exc)) from exc
                continuation_error = ""
                if result["status"] in ("executed", "failed"):
                    try:
                        await api_send_message(
                            conv_id, ChatMessageBody(content="", resume_action_id=action_id, stream=False)
                        )
                    except HTTPException as exc:
                        continuation_error = str(exc.detail)
                return {"action": result, "continuation_error": continuation_error}
            finally:
                terminal_approvals.pop(action_id, None)

        # Finishing the chat turn belongs to Studio, even if the view is closed.
        task = asyncio.create_task(approve_and_continue())
        terminal_approvals[action_id] = task
        return await asyncio.shield(task)

    return router
