"""MCP server management and MCP action approval API routes for Studio."""

from __future__ import annotations

from typing import Any

from mcp_client import McpError, McpManager, mcp_available, parse_import_payload
from studio_models import (
    McpAlwaysAllowBody,
    McpEnabledBody,
    McpImportBody,
    McpServerSaveBody,
    McpToolCallBody,
)


def create_mcp_router(mcp_manager: McpManager) -> Any:
    from fastapi import APIRouter, HTTPException

    router = APIRouter()
    store = mcp_manager.store

    def _status(name: str) -> dict[str, Any]:
        if name not in store.raw_servers():
            raise HTTPException(status_code=404, detail=f"MCP server {name!r} not found.")
        return mcp_manager.server_status(name)

    @router.get("/api/mcp/servers")
    async def api_list_servers() -> dict[str, Any]:
        return {
            "available": mcp_available(),
            "config_path": str(store.config_path),
            "servers": mcp_manager.list_servers(),
        }

    @router.put("/api/mcp/servers/{name}")
    async def api_save_server(name: str, body: McpServerSaveBody) -> dict[str, Any]:
        # Saving from the Studio UI is the user's explicit confirmation of the
        # exact launch command / URL, so the definition becomes trusted.
        try:
            store.save(name, body.config, trust=True, previous_name=body.previous_name)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if body.previous_name and body.previous_name != name:
            await mcp_manager.disconnect(body.previous_name)
        await mcp_manager.disconnect(name)
        return _status(name)

    @router.delete("/api/mcp/servers/{name}")
    async def api_delete_server(name: str) -> dict[str, Any]:
        await mcp_manager.disconnect(name)
        try:
            store.delete(name)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"MCP server {name!r} not found.") from exc
        return {"ok": True}

    @router.post("/api/mcp/import")
    async def api_import_servers(body: McpImportBody) -> dict[str, Any]:
        try:
            servers = parse_import_payload(body.json_text)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        imported: list[str] = []
        errors: dict[str, str] = {}
        for name, raw in servers.items():
            try:
                store.save(str(name), raw if isinstance(raw, dict) else {}, trust=True)
                await mcp_manager.disconnect(str(name))
                imported.append(str(name))
            except ValueError as exc:
                errors[str(name)] = str(exc)
        if not imported and errors:
            raise HTTPException(status_code=400, detail="; ".join(f"{k}: {v}" for k, v in errors.items()))
        return {"imported": imported, "errors": errors}

    @router.post("/api/mcp/servers/{name}/enabled")
    async def api_set_enabled(name: str, body: McpEnabledBody) -> dict[str, Any]:
        try:
            store.update_fields(name, disabled=not body.enabled)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"MCP server {name!r} not found.") from exc
        except McpError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not body.enabled:
            await mcp_manager.disconnect(name)
        return _status(name)

    @router.post("/api/mcp/servers/{name}/trust")
    async def api_trust_server(name: str) -> dict[str, Any]:
        try:
            store.trust(name)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"MCP server {name!r} not found.") from exc
        except McpError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return _status(name)

    @router.post("/api/mcp/servers/{name}/connect")
    async def api_connect_server(name: str) -> dict[str, Any]:
        _status(name)
        try:
            await mcp_manager.connect(name, force=True)
        except McpError:
            pass  # the error is reported in the status payload
        return _status(name)

    @router.post("/api/mcp/servers/{name}/disconnect")
    async def api_disconnect_server(name: str) -> dict[str, Any]:
        _status(name)
        await mcp_manager.disconnect(name)
        return _status(name)

    @router.post("/api/mcp/servers/{name}/tools/{tool}/always-allow")
    async def api_always_allow(name: str, tool: str, body: McpAlwaysAllowBody) -> dict[str, Any]:
        try:
            current = set(store.get(name).get("alwaysAllow") or [])
            current = current | {tool} if body.allow else current - {tool}
            store.update_fields(name, alwaysAllow=sorted(current))
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=f"MCP server {name!r} not found.") from exc
        except McpError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return _status(name)

    @router.post("/api/mcp/servers/{name}/tools/{tool}/call")
    async def api_call_tool(name: str, tool: str, body: McpToolCallBody) -> dict[str, Any]:
        # A direct, user-initiated test call from the Integrations page.
        _status(name)
        try:
            return await mcp_manager.call_tool(name, tool, body.arguments)
        except McpError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @router.get("/api/mcp/actions")
    def api_list_actions(conversation_id: str | None = None) -> dict[str, Any]:
        return {"actions": mcp_manager.list_actions(conversation_id=conversation_id)}

    @router.post("/api/mcp/actions/{action_id}/approve")
    async def api_approve_action(action_id: str) -> dict[str, Any]:
        try:
            return await mcp_manager.approve_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/api/mcp/actions/{action_id}/reject")
    def api_reject_action(action_id: str) -> dict[str, Any]:
        try:
            return mcp_manager.reject_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/api/mcp/actions/{action_id}/cancel")
    async def api_cancel_action(action_id: str) -> dict[str, Any]:
        try:
            return mcp_manager.cancel_action(action_id)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    return router
