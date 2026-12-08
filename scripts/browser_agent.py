#!/usr/bin/env python3
"""Playwright browser automation and AI web-task runner for SmartCore Studio."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import ipaddress
import json
import os
from pathlib import Path
import re
import sys
from typing import Any, Mapping
from urllib.parse import urlparse
import uuid

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from chat_engine import stream_chat_completion  # noqa: E402


PROJECT_ROOT = Path(__file__).resolve().parent.parent

_BLOCKED_HOSTS = {
    "metadata.google.internal",
    "metadata.goog",
    "169.254.169.254",
}


def get_browser_media_dir(base_dir: Path | None = None) -> Path:
    data_dir = os.environ.get("SMARTCORE_DATA_DIR", "").strip()
    root = base_dir or (Path(data_dir) if data_dir else PROJECT_ROOT)
    target = root / ".smartcore" / "media" / "browser"
    target.mkdir(parents=True, exist_ok=True)
    return target


def validate_browser_url(raw_url: str) -> str:
    """Validate and normalize a user/LLM-supplied browser URL safely."""
    candidate = raw_url.strip()
    if not candidate:
        raise ValueError("URL cannot be empty.")
    if re.match(
        r"^(javascript|data|vbscript|file|about|chrome|edge|blob):",
        candidate,
        re.IGNORECASE,
    ):
        scheme = candidate.split(":", 1)[0]
        raise ValueError(f"Unsupported URL scheme {scheme!r}. Only http/https are allowed.")
    if "://" not in candidate:
        candidate = f"https://{candidate}"

    parsed = urlparse(candidate)
    if parsed.scheme.lower() not in ("http", "https"):
        raise ValueError(f"Unsupported URL scheme {parsed.scheme!r}. Only http/https are allowed.")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise ValueError("URL must include a hostname.")
    if host in _BLOCKED_HOSTS:
        raise ValueError(f"Access to metadata host {host!r} is blocked.")

    try:
        ip = ipaddress.ip_address(host)
        if ip.is_link_local:
            raise ValueError("Access to link-local IP addresses is blocked.")
    except ValueError as exc:
        if "link-local" in str(exc):
            raise

    return candidate


class BrowserSessionManager:
    """Manage a single local Playwright browser session cleanly."""

    def __init__(self, *, media_dir: Path | None = None) -> None:
        self._media_dir = media_dir
        self._lock = asyncio.Lock()
        self._pw: Any = None
        self._browser: Any = None
        self._context: Any = None
        self._page: Any = None
        self._headless: bool = True
        self._engine_label: str = ""
        self._last_state: dict[str, Any] | None = None

    def _screenshot_dir(self) -> Path:
        return self._media_dir or get_browser_media_dir()

    async def _ensure_page(self, *, headless: bool | None = None) -> Any:
        try:
            from playwright.async_api import async_playwright
        except ImportError as exc:
            raise RuntimeError(
                "Playwright is not installed. Run: python -m pip install playwright"
            ) from exc

        desired_headless = self._headless if headless is None else headless
        if self._page is not None and self._headless == desired_headless:
            try:
                if not self._page.is_closed():
                    return self._page
            except Exception:
                pass

        await self.close()
        self._headless = desired_headless
        self._pw = await async_playwright().start()

        launch_errors: list[str] = []
        attempts = [
            ("playwright-chromium", {"headless": desired_headless}),
            ("msedge", {"channel": "msedge", "headless": desired_headless}),
            ("chrome", {"channel": "chrome", "headless": desired_headless}),
        ]
        for label, kwargs in attempts:
            try:
                self._browser = await self._pw.chromium.launch(**kwargs)
                self._engine_label = label
                break
            except Exception as exc:
                launch_errors.append(f"{label}: {type(exc).__name__}: {exc}")

        if self._browser is None:
            await self.close()
            raise RuntimeError(
                "Could not launch Chromium, Microsoft Edge, or Google Chrome: "
                + " | ".join(launch_errors)
            )

        self._context = await self._browser.new_context(
            viewport={"width": 1280, "height": 800}
        )
        self._page = await self._context.new_page()
        self._page.set_default_timeout(15000)
        return self._page

    async def _capture_state(self, page: Any) -> dict[str, Any]:
        snap_name = f"snap_{datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}.png"
        snap_dir = self._screenshot_dir()
        snap_dir.mkdir(parents=True, exist_ok=True)
        snap_path = snap_dir / snap_name
        await page.screenshot(path=str(snap_path), full_page=False)

        title = await page.title()
        snapshot = await page.evaluate(
            """() => {
                const bodyText = (document.body && document.body.innerText) ? document.body.innerText : "";
                const links = Array.from(document.querySelectorAll("a[href]"))
                    .slice(0, 15)
                    .map(a => ({
                        text: (a.innerText || "").trim().slice(0, 60),
                        href: a.href
                    }))
                    .filter(item => item.text || item.href);
                const inputs = Array.from(document.querySelectorAll("input, textarea, select, button"))
                    .slice(0, 15)
                    .map(el => ({
                        tag: el.tagName.toLowerCase(),
                        type: el.getAttribute("type") || "",
                        id: el.id || "",
                        name: el.getAttribute("name") || "",
                        placeholder: el.getAttribute("placeholder") || "",
                        text: (el.innerText || el.value || "").trim().slice(0, 50)
                    }));
                return {
                    text: bodyText.replace(/\\s+/g, " ").trim().slice(0, 3000),
                    links,
                    inputs
                };
            }"""
        )

        state = {
            "active": True,
            "engine": self._engine_label,
            "headless": self._headless,
            "url": page.url,
            "title": title,
            "text_excerpt": snapshot.get("text", ""),
            "links": snapshot.get("links", []),
            "inputs": snapshot.get("inputs", []),
            "screenshot_file": snap_name,
            "screenshot_url": f"/api/media/files/browser/{snap_name}",
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        self._last_state = state
        return state

    def status(self) -> dict[str, Any]:
        active = self._page is not None and not self._page.is_closed()
        if self._last_state:
            return {**self._last_state, "active": active}
        return {
            "active": False,
            "engine": self._engine_label,
            "headless": self._headless,
            "url": "",
            "title": "",
            "text_excerpt": "",
            "links": [],
            "inputs": [],
            "screenshot_file": "",
            "screenshot_url": "",
        }

    async def navigate(self, url: str, *, headless: bool | None = None) -> dict[str, Any]:
        safe_url = validate_browser_url(url)
        async with self._lock:
            page = await self._ensure_page(headless=headless)
            await page.goto(safe_url, wait_until="domcontentloaded", timeout=25000)
            try:
                await page.wait_for_load_state("networkidle", timeout=3000)
            except Exception:
                pass
            return await self._capture_state(page)

    async def click(self, selector: str) -> dict[str, Any]:
        target = selector.strip()
        if not target:
            raise ValueError("Selector cannot be empty.")
        async with self._lock:
            page = await self._ensure_page()
            await page.locator(target).first.click(timeout=10000)
            try:
                await page.wait_for_load_state("domcontentloaded", timeout=5000)
            except Exception:
                pass
            return await self._capture_state(page)

    async def fill(self, selector: str, value: str, *, submit: bool = False) -> dict[str, Any]:
        target = selector.strip()
        if not target:
            raise ValueError("Selector cannot be empty.")
        async with self._lock:
            page = await self._ensure_page()
            locator = page.locator(target).first
            await locator.fill(value, timeout=10000)
            if submit:
                await locator.press("Enter")
                try:
                    await page.wait_for_load_state("domcontentloaded", timeout=5000)
                except Exception:
                    pass
            return await self._capture_state(page)

    async def screenshot(self, *, headless: bool | None = None) -> dict[str, Any]:
        async with self._lock:
            page = await self._ensure_page(headless=headless)
            return await self._capture_state(page)

    async def close(self) -> dict[str, Any]:
        for resource_name in ("_page", "_context", "_browser"):
            res = getattr(self, resource_name, None)
            setattr(self, resource_name, None)
            if res is not None:
                try:
                    await res.close()
                except Exception:
                    pass
        if self._pw is not None:
            pw = self._pw
            self._pw = None
            try:
                await pw.stop()
            except Exception:
                pass
        return self.status()


def _parse_agent_json(raw_text: str) -> dict[str, Any]:
    cleaned = raw_text.strip()
    fence_match = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, re.DOTALL)
    if fence_match:
        cleaned = fence_match.group(1)
    else:
        brace_match = re.search(r"\{.*\}", cleaned, re.DOTALL)
        if brace_match:
            cleaned = brace_match.group(0)
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    return {"action": "done", "answer": raw_text.strip()}


async def run_ai_browser_task(
    *,
    browser: BrowserSessionManager,
    config_path: Path,
    environ: Mapping[str, str],
    task: str,
    model: str = "smart-core",
    start_url: str | None = None,
    headless: bool = True,
    max_steps: int = 5,
    gateway_url: str | None = None,
    master_key: str = "",
) -> dict[str, Any]:
    """Execute a bounded LLM-guided browser automation workflow."""
    steps_log: list[dict[str, Any]] = []
    if start_url and start_url.strip():
        state = await browser.navigate(start_url.strip(), headless=headless)
        steps_log.append(
            {
                "step": 0,
                "action": "navigate",
                "target": state["url"],
                "title": state["title"],
                "screenshot_url": state["screenshot_url"],
            }
        )
    else:
        state = browser.status()

    system_prompt = (
        "You are SmartCore Browser Agent. Given a user task and the current browser page state, "
        "return ONLY a single JSON object with one action:\n"
        '1. {"action":"navigate","url":"https://...","reason":"..."}\n'
        '2. {"action":"click","selector":"css_selector","reason":"..."}\n'
        '3. {"action":"fill","selector":"css_selector","value":"text","submit":true,"reason":"..."}\n'
        '4. {"action":"done","answer":"concise final answer based ONLY on observed page text"}\n'
        "Never invent unvisited page contents. Prefer 'done' once you have enough information."
    )

    final_answer = ""
    for step_num in range(1, max_steps + 1):
        observation = {
            "url": state.get("url", ""),
            "title": state.get("title", ""),
            "text_excerpt": state.get("text_excerpt", "")[:2200],
            "links": state.get("links", [])[:10],
            "inputs": state.get("inputs", [])[:10],
        }
        messages = [
            {"role": "system", "content": system_prompt},
            {
                "role": "user",
                "content": (
                    f"Task: {task}\n\n"
                    f"Current browser state:\n{json.dumps(observation, ensure_ascii=False)}"
                ),
            },
        ]

        llm_reply = ""
        llm_error = ""
        async for ev in stream_chat_completion(
            config_path=config_path,
            environ=environ,
            messages=messages,
            requested_model=model,
            gateway_url=gateway_url,
            master_key=master_key,
            temperature=0.1,
        ):
            if ev["type"] == "done":
                llm_reply = str(ev["content"])
            elif ev["type"] == "error":
                llm_error = str(ev["message"])

        if llm_error:
            raise RuntimeError(llm_error)

        decision = _parse_agent_json(llm_reply)
        action = str(decision.get("action", "done")).lower()

        if action == "navigate" and decision.get("url"):
            state = await browser.navigate(str(decision["url"]), headless=headless)
            steps_log.append(
                {
                    "step": step_num,
                    "action": "navigate",
                    "target": state["url"],
                    "reason": str(decision.get("reason", "")),
                    "screenshot_url": state["screenshot_url"],
                }
            )
        elif action == "click" and decision.get("selector"):
            state = await browser.click(str(decision["selector"]))
            steps_log.append(
                {
                    "step": step_num,
                    "action": "click",
                    "target": str(decision["selector"]),
                    "reason": str(decision.get("reason", "")),
                    "screenshot_url": state["screenshot_url"],
                }
            )
        elif action == "fill" and decision.get("selector"):
            state = await browser.fill(
                str(decision["selector"]),
                str(decision.get("value", "")),
                submit=bool(decision.get("submit", False)),
            )
            steps_log.append(
                {
                    "step": step_num,
                    "action": "fill",
                    "target": str(decision["selector"]),
                    "reason": str(decision.get("reason", "")),
                    "screenshot_url": state["screenshot_url"],
                }
            )
        else:
            final_answer = str(decision.get("answer") or llm_reply).strip()
            steps_log.append(
                {
                    "step": step_num,
                    "action": "done",
                    "target": state.get("url", ""),
                    "screenshot_url": state.get("screenshot_url", ""),
                }
            )
            break

    if not final_answer:
        final_answer = (
            f"Completed {len(steps_log)} browser step(s) on {state.get('url', '')}.\n\n"
            f"Observed text:\n{state.get('text_excerpt', '')[:800]}"
        )

    return {
        "answer": final_answer,
        "state": state,
        "steps": steps_log,
    }
