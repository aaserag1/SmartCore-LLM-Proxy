"""Workspace browsing and approval API routes for Studio."""

from __future__ import annotations

import json
from typing import Any

from command_runner import stream_action_output
from studio_models import WorkspaceOpenBody
from workspace_agent import (
    WorkspaceManager,
    list_workspace_tree,
    read_workspace_file,
    validate_workspace_root,
)


def create_workspace_router(workspace_manager: WorkspaceManager) -> Any:
    from fastapi import APIRouter, HTTPException
    from fastapi.responses import StreamingResponse

    router = APIRouter()

    @router.get("/api/workspace/recent")
    def api_workspace_recent() -> dict[str, Any]:
        return {"recent_folders": workspace_manager.recent_folders()}

    @router.post("/api/workspace/open")
    def api_workspace_open(body: WorkspaceOpenBody) -> dict[str, Any]:
        try:
            return workspace_manager.register_folder(body.path)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/api/workspace/tree")
    def api_workspace_tree(path: str, subpath: str = ".") -> dict[str, Any]:
        try:
            root = validate_workspace_root(path)
            return list_workspace_tree(root, subpath=subpath)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/api/workspace/file")
    def api_workspace_file(
        root: str, path: str, start_line: int = 1, end_line: int = 250
    ) -> dict[str, Any]:
        try:
            ws_root = validate_workspace_root(root)
            return read_workspace_file(ws_root, path, start_line=start_line, end_line=end_line)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/api/workspace/actions")
    def api_workspace_actions(conversation_id: str | None = None) -> dict[str, Any]:
        return {"actions": workspace_manager.list_actions(conversation_id=conversation_id)}

    @router.post("/api/workspace/actions/{action_id}/approve")
    async def api_workspace_approve(action_id: str) -> dict[str, Any]:
        try:
            return await workspace_manager.approve_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/api/workspace/actions/{action_id}/output")
    async def api_workspace_action_output(action_id: str) -> Any:
        if workspace_manager.get_action(action_id) is None:
            raise HTTPException(status_code=404, detail="Workspace action not found.")

        async def sse_events() -> Any:
            async for event in stream_action_output(action_id, workspace_manager.get_action):
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"

        return StreamingResponse(
            sse_events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"}
        )

    @router.post("/api/workspace/actions/{action_id}/cancel")
    def api_workspace_cancel(action_id: str) -> dict[str, Any]:
        try:
            return workspace_manager.cancel_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post("/api/workspace/actions/{action_id}/reject")
    def api_workspace_reject(action_id: str) -> dict[str, Any]:
        try:
            return workspace_manager.reject_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    return router
