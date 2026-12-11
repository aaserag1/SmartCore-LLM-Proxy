"""Playwright/browser automation API routes for Studio."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from browser_agent import BrowserSessionManager, run_ai_browser_task
from studio_models import (
    BrowserClickBody,
    BrowserFillBody,
    BrowserNavigateBody,
    BrowserTaskBody,
)
from studio_runtime import GatewayProcessManager, effective_env


def create_browser_router(
    browser_manager: BrowserSessionManager,
    *,
    config_path: Path,
    env_path: Path,
    gateway: GatewayProcessManager,
) -> Any:
    from fastapi import APIRouter, HTTPException

    router = APIRouter()

    @router.get("/api/browser/status")
    def api_browser_status() -> dict[str, Any]:
        return browser_manager.status()

    @router.post("/api/browser/navigate")
    async def api_browser_navigate(body: BrowserNavigateBody) -> dict[str, Any]:
        try:
            return await browser_manager.navigate(body.url, headless=body.headless)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @router.post("/api/browser/click")
    async def api_browser_click(body: BrowserClickBody) -> dict[str, Any]:
        try:
            return await browser_manager.click(body.selector)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @router.post("/api/browser/fill")
    async def api_browser_fill(body: BrowserFillBody) -> dict[str, Any]:
        try:
            return await browser_manager.fill(body.selector, body.value, submit=body.submit)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @router.post("/api/browser/screenshot")
    async def api_browser_screenshot() -> dict[str, Any]:
        try:
            return await browser_manager.screenshot()
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc

    @router.post("/api/browser/close")
    async def api_browser_close() -> dict[str, Any]:
        return await browser_manager.close()

    @router.post("/api/browser/task")
    async def api_browser_task(body: BrowserTaskBody) -> dict[str, Any]:
        env_map = effective_env(env_path)
        gw = gateway.status()
        gateway_base = f"http://{gw['host']}:{gw['port']}" if gw["status"] == "running" else None
        master_key = env_map.get("LITELLM_MASTER_KEY", "").strip()
        try:
            return await run_ai_browser_task(
                browser=browser_manager,
                config_path=config_path,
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

    return router
