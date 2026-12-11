"""Local computer, terminal, and approval API routes for Studio."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from command_runner import stream_action_output
from computer_agent import (
    QUICK_APPS,
    ComputerUseManager,
    capture_screen,
    get_system_info,
    list_os_directory,
    list_processes,
)
from studio_models import (
    ComputerKeyboardBody,
    ComputerLaunchBody,
    ComputerMouseBody,
    ComputerTerminalBody,
)


def create_computer_router(computer_manager: ComputerUseManager, media_root: Path) -> Any:
    from fastapi import APIRouter, HTTPException

    router = APIRouter()

    @router.get("/api/computer/status")
    async def api_computer_status() -> dict[str, Any]:
        sys_info, processes = await asyncio.gather(
            asyncio.to_thread(get_system_info),
            asyncio.to_thread(list_processes, 25),
        )
        comp_dir = media_root / "computer"
        last_snap = ""
        if comp_dir.is_dir():
            snaps = sorted(
                comp_dir.glob("screen_*.png"),
                key=lambda path: path.stat().st_mtime,
                reverse=True,
            )
            if snaps:
                last_snap = f"/api/media/files/computer/{snaps[0].name}"
        return {
            "system": sys_info,
            "processes": processes,
            "quick_apps": list(QUICK_APPS.values()),
            "actions": computer_manager.list_actions(limit=30),
            "last_screenshot_url": last_snap,
        }

    @router.get("/api/computer/dir")
    async def api_computer_dir(path: str | None = None) -> dict[str, Any]:
        try:
            return await asyncio.to_thread(list_os_directory, path)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/api/computer/screenshot")
    async def api_computer_screenshot() -> dict[str, Any]:
        try:
            return await asyncio.to_thread(capture_screen, media_root)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @router.post("/api/computer/terminal")
    async def api_computer_terminal(body: ComputerTerminalBody) -> dict[str, Any]:
        try:
            return await computer_manager.execute_direct(
                tool_name="run_terminal",
                args={"command": body.command, "cwd": body.cwd, "timeout_s": body.timeout_s},
                reason="Direct Computer Console terminal execution",
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/api/computer/launch")
    async def api_computer_launch(body: ComputerLaunchBody) -> dict[str, Any]:
        try:
            return await computer_manager.execute_direct(
                tool_name="open_app",
                args={"app": body.app, "path": body.path, "url": body.url},
                reason="Direct Computer Console app/target launch",
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/api/computer/mouse")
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

    @router.post("/api/computer/keyboard")
    async def api_computer_keyboard(body: ComputerKeyboardBody) -> dict[str, Any]:
        try:
            return await computer_manager.execute_direct(
                tool_name="keyboard_action",
                args={"text": body.text, "keys": body.keys},
                reason="Direct Computer Console keyboard input",
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/api/computer/actions")
    def api_computer_actions(conversation_id: str | None = None) -> dict[str, Any]:
        return {"actions": computer_manager.list_actions(conversation_id=conversation_id)}

    @router.post("/api/computer/actions/{action_id}/approve")
    async def api_computer_approve(action_id: str) -> dict[str, Any]:
        try:
            return await computer_manager.approve_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/api/computer/actions/{action_id}/output")
    async def api_computer_action_output(action_id: str) -> Any:
        from fastapi.responses import StreamingResponse

        if computer_manager.get_action(action_id) is None:
            raise HTTPException(status_code=404, detail="Computer action not found.")

        async def sse_events() -> Any:
            async for event in stream_action_output(action_id, computer_manager.get_action):
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"

        return StreamingResponse(
            sse_events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"}
        )

    @router.post("/api/computer/actions/{action_id}/cancel")
    def api_computer_cancel(action_id: str) -> dict[str, Any]:
        try:
            return computer_manager.cancel_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post("/api/computer/actions/{action_id}/reject")
    def api_computer_reject(action_id: str) -> dict[str, Any]:
        try:
            return computer_manager.reject_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    return router
