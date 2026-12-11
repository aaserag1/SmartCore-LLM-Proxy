#!/usr/bin/env python3
"""Playwright browser automation and AI web-task runner for SmartCore Studio."""

from __future__ import annotations

import asyncio
from base64 import b64decode
from datetime import datetime, timezone
import ipaddress
import json
import os
from pathlib import Path
import re
import sys
from typing import Any, AsyncIterator, Mapping
from urllib.parse import urlparse
import uuid

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from agent_protocol import BROWSER_TOOLS, TOOL_JSON_FORMAT_RULE, describe_tools, parse_tool_json  # noqa: E402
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


def get_browser_profile_dir(base_dir: Path | None = None) -> Path:
    data_dir = os.environ.get("SMARTCORE_DATA_DIR", "").strip()
    root = base_dir or (Path(data_dir) if data_dir else PROJECT_ROOT)
    target = root / ".smartcore" / "browser-profile"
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

    def __init__(
        self,
        *,
        media_dir: Path | None = None,
        profile_dir: Path | None = None,
    ) -> None:
        self._media_dir = media_dir
        self._profile_dir = profile_dir
        self._lock = asyncio.Lock()
        self._pw: Any = None
        self._browser: Any = None
        self._context: Any = None
        self._page: Any = None
        self._headless: bool = True
        self._engine_label: str = ""
        self._last_state: dict[str, Any] | None = None
        self._persistent_lock = asyncio.Lock()
        self._persistent_pw: Any = None
        self._persistent_context: Any = None
        self._persistent_page: Any = None
        self._persistent_engine: str = ""
        self._persistent_last_state: dict[str, Any] | None = None

    def _screenshot_dir(self) -> Path:
        return self._media_dir or get_browser_media_dir()

    def _resolved_profile_dir(self) -> Path:
        return self._profile_dir or get_browser_profile_dir()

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

        await self.close(include_persistent=False)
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
            await self.close(include_persistent=False)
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

    async def close_persistent(self) -> dict[str, Any]:
        for resource_name in ("_persistent_page", "_persistent_context"):
            res = getattr(self, resource_name, None)
            setattr(self, resource_name, None)
            if res is not None:
                try:
                    await res.close()
                except Exception:
                    pass
        if self._persistent_pw is not None:
            pw = self._persistent_pw
            self._persistent_pw = None
            try:
                await pw.stop()
            except Exception:
                pass
        return self.persistent_status()

    def persistent_status(self) -> dict[str, Any]:
        active = False
        url = ""
        title = ""
        if self._persistent_page is not None:
            try:
                if not self._persistent_page.is_closed():
                    active = True
                    url = self._persistent_page.url or ""
            except Exception:
                active = False
        if self._persistent_last_state:
            title = str(self._persistent_last_state.get("title") or "")
            if not url:
                url = str(self._persistent_last_state.get("url") or "")
        return {
            "active": active,
            "engine": self._persistent_engine,
            "url": url,
            "title": title,
            "screenshot_file": (
                self._persistent_last_state.get("screenshot_file", "")
                if self._persistent_last_state
                else ""
            ),
            "screenshot_url": (
                self._persistent_last_state.get("screenshot_url", "")
                if self._persistent_last_state
                else ""
            ),
            "profile_dir": str(self._resolved_profile_dir()),
            "updated_at": (
                self._persistent_last_state.get("updated_at", "")
                if self._persistent_last_state
                else ""
            ),
        }

    async def open_persistent(self, url: str) -> dict[str, Any]:
        """Launch or reuse a visible persistent browser window for logged-in web chats."""
        try:
            from playwright.async_api import async_playwright
        except ImportError as exc:
            raise RuntimeError(
                "Playwright is not installed. Run: python -m pip install playwright"
            ) from exc

        safe_url = validate_browser_url(url)
        async with self._persistent_lock:
            page = self._persistent_page
            need_launch = page is None
            if page is not None:
                try:
                    need_launch = page.is_closed()
                except Exception:
                    need_launch = True

            if need_launch:
                await self.close_persistent()
                profile_dir = self._resolved_profile_dir()
                profile_dir.mkdir(parents=True, exist_ok=True)
                self._persistent_pw = await async_playwright().start()

                attempts = [
                    ("msedge", {"channel": "msedge", "headless": False}),
                    ("chrome", {"channel": "chrome", "headless": False}),
                    ("playwright-chromium", {"headless": False}),
                ]
                errors: list[str] = []
                for label, kwargs in attempts:
                    try:
                        self._persistent_context = await self._persistent_pw.chromium.launch_persistent_context(
                            str(profile_dir),
                            viewport={"width": 1280, "height": 860},
                            **kwargs,
                        )
                        self._persistent_engine = label
                        break
                    except Exception as exc:
                        errors.append(f"{label}: {type(exc).__name__}: {exc}")

                if self._persistent_context is None:
                    await self.close_persistent()
                    raise RuntimeError(
                        "Could not launch persistent Edge/Chrome/Chromium window: "
                        + " | ".join(errors)
                    )

                pages = list(getattr(self._persistent_context, "pages", []) or [])
                self._persistent_page = (
                    pages[0] if pages else await self._persistent_context.new_page()
                )
                self._persistent_page.set_default_timeout(15000)

            page = self._persistent_page
            await page.goto(safe_url, wait_until="domcontentloaded", timeout=30000)
            try:
                await page.wait_for_load_state("networkidle", timeout=3000)
            except Exception:
                pass
            title = await page.title()
            snap_name = f"bridge_{datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}.png"
            snap_dir = self._screenshot_dir()
            snap_dir.mkdir(parents=True, exist_ok=True)
            try:
                await page.screenshot(path=str(snap_dir / snap_name), full_page=False)
                snap_url = f"/api/media/files/browser/{snap_name}"
            except Exception:
                snap_name = ""
                snap_url = ""

            self._persistent_last_state = {
                "active": True,
                "engine": self._persistent_engine,
                "url": page.url,
                "title": title,
                "screenshot_file": snap_name,
                "screenshot_url": snap_url,
                "profile_dir": str(self._resolved_profile_dir()),
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
            return dict(self._persistent_last_state)

    async def _inspect_persistent_chat(
        self, page: Any, adapter: Mapping[str, Any]
    ) -> dict[str, Any]:
        title = await page.title()
        res_selectors = [str(s) for s in (adapter.get("response_selectors") or []) if str(s).strip()]
        stop_selectors = [str(s) for s in (adapter.get("stop_selectors") or []) if str(s).strip()]
        data = await page.evaluate(
            """({ responseSelectors, stopSelectors }) => {
                const bodyText = (document.body && document.body.innerText) ? document.body.innerText : "";
                const hasPassword = Boolean(document.querySelector("input[type='password']"));
                const challengeChecks = [
                    "[class*='cf-turnstile']",
                    "iframe[src*='challenges.cloudflare.com']",
                    "iframe[src*='recaptcha']",
                    "iframe[src*='hcaptcha']",
                    "#challenge-running",
                ];
                const challengeMarkers = challengeChecks.filter(sel => {
                    try { return Boolean(document.querySelector(sel)); } catch { return false; }
                });

                let responses = [];
                for (const sel of responseSelectors) {
                    try {
                        const nodes = Array.from(document.querySelectorAll(sel));
                        if (nodes.length > 0) {
                            responses = nodes
                                .map(el => (el.innerText || el.textContent || "").trim())
                                .filter(Boolean);
                            if (responses.length > 0) break;
                        }
                    } catch {}
                }

                let generating = false;
                for (const sel of stopSelectors) {
                    try {
                        const el = document.querySelector(sel);
                        if (el && el.offsetParent !== null) {
                            generating = true;
                            break;
                        }
                    } catch {}
                }

                return {
                    url: window.location.href,
                    body_text: bodyText.slice(0, 3000),
                    has_password_input: hasPassword,
                    challenge_markers: challengeMarkers,
                    responses,
                    generating
                };
            }""",
            {"responseSelectors": res_selectors, "stopSelectors": stop_selectors},
        )
        return {"title": title, **data}

    async def prompt_persistent_chat(
        self,
        *,
        prompt: str,
        adapter: Mapping[str, Any],
        timeout_s: float = 120.0,
        gate_detector: Any = None,
        attachment: Mapping[str, str] | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """Send a prompt to the open persistent web-chat page and stream text increments."""
        async with self._persistent_lock:
            page = self._persistent_page
            if page is None or page.is_closed():
                yield {
                    "type": "error",
                    "code": "not_open",
                    "message": "Persistent browser chat tab is not open.",
                }
                return

            initial = await self._inspect_persistent_chat(page, adapter)
            if gate_detector is not None:
                blocked, reason = gate_detector(
                    title=initial.get("title", ""),
                    url=initial.get("url", ""),
                    body_text=initial.get("body_text", ""),
                    has_password_input=bool(initial.get("has_password_input")),
                    challenge_markers=initial.get("challenge_markers") or (),
                )
                if blocked:
                    yield {"type": "error", "code": "needs_human_action", "message": reason}
                    return

            baseline_responses = list(initial.get("responses") or [])
            baseline_count = len(baseline_responses)
            baseline_last = baseline_responses[-1] if baseline_responses else ""
            if initial.get("generating"):
                yield {"type": "error", "code": "busy", "message": "This browser tab is already generating a reply."}
                return

            input_selectors = [
                str(s) for s in (adapter.get("input_selectors") or []) if str(s).strip()
            ]
            input_locator = None
            for sel in input_selectors:
                try:
                    loc = page.locator(sel).first
                    if await loc.is_visible(timeout=800):
                        input_locator = loc
                        break
                except Exception:
                    continue

            if input_locator is None:
                yield {
                    "type": "error",
                    "code": "adapter_error",
                    "message": "Could not find a visible chat input box on this page. Check site login or update the adapter selectors.",
                }
                return

            try:
                if await input_locator.evaluate("el => (el.isContentEditable ? el.innerText : el.value || '').trim()"):
                    raise ValueError("The browser tab has an unsent draft.")
                if attachment:
                    await self._attach_persistent_image(page, input_locator, adapter, attachment)
                await input_locator.click(timeout=5000)
                try:
                    await input_locator.fill(prompt, timeout=5000)
                except Exception:
                    await input_locator.evaluate(
                        """(el, val) => {
                            if (el.isContentEditable) {
                                el.focus();
                                el.textContent = val;
                            } else {
                                el.value = val;
                            }
                            el.dispatchEvent(new Event('input', { bubbles: true }));
                        }""",
                        prompt,
                    )
            except Exception as exc:
                yield {
                    "type": "error",
                    "code": "adapter_error",
                    "message": f"Failed to type prompt into page: {exc}",
                }
                return

            send_button = None
            for sel in adapter.get("send_selectors") or []:
                try:
                    btn = page.locator(str(sel)).first
                    if await btn.is_visible(timeout=500) and await btn.is_enabled(timeout=500):
                        send_button = btn
                        break
                except Exception:
                    continue
            if send_button is not None:
                await send_button.click(timeout=3000)
            elif not attachment and adapter.get("submit_on_enter", True):
                await input_locator.press("Enter")
            else:
                yield {
                    "type": "error",
                    "code": "adapter_error",
                    "message": "Could not trigger Send button on this page.",
                }
                return

            emitted = ""
            clock = asyncio.get_running_loop().time
            start_t = quiet_since = clock()
            saw_generating = False
            while clock() - start_t < timeout_s:
                await asyncio.sleep(0.25)
                snap = await self._inspect_persistent_chat(page, adapter)
                if gate_detector is not None:
                    blocked, reason = gate_detector(
                        title=snap.get("title", ""),
                        url=snap.get("url", ""),
                        body_text=snap.get("body_text", ""),
                        has_password_input=bool(snap.get("has_password_input")),
                        challenge_markers=snap.get("challenge_markers") or (),
                    )
                    if blocked:
                        yield {"type": "error", "code": "needs_human_action", "message": reason}
                        return

                responses = list(snap.get("responses") or [])
                latest = ""
                if len(responses) > baseline_count:
                    latest = responses[-1]
                elif adapter.get("single_container") and responses and responses[-1] != baseline_last:
                    latest = responses[-1]
                    if baseline_last and latest.startswith(baseline_last + "\n"):
                        latest = latest[len(baseline_last):].strip()

                if snap.get("generating"):
                    saw_generating = True
                    quiet_since = clock()
                if latest and latest != emitted:
                    quiet_since = clock()
                    if latest.startswith(emitted):
                        yield {"type": "delta", "content": latest[len(emitted):]}
                    else:
                        yield {"type": "replace", "content": latest}
                    emitted = latest
                elif latest and not snap.get("generating") and clock() - quiet_since >= (1.2 if saw_generating else 3):
                    yield {"type": "done", "content": emitted}
                    return

            yield {
                "type": "error",
                "code": "timeout",
                "message": "The persistent browser did not finish its reply before timeout.",
            }

    @staticmethod
    async def _attach_persistent_image(page: Any, composer: Any, adapter: Mapping[str, Any], attachment: Mapping[str, str]) -> None:
        selectors = adapter.get("attachment_input_selectors") or ()

        async def locate_input() -> Any:
            for selector in selectors:
                field = page.locator(selector).and_(page.locator("input[type='file']:not([disabled])"))
                if await field.count() == 1:
                    return field
            field = page.locator("input[type='file'][accept*='image/' i]:not([disabled]), input[type='file'][accept*='.png' i]:not([disabled])")
            if await field.count() == 1:
                return field
            local = composer.locator("xpath=ancestor::form[1]").locator("input[type='file']:not([disabled]):not([accept])")
            return local if await local.count() == 1 else None

        field = await locate_input()
        if field is None:
            for selector in adapter.get("attachment_button_selectors") or ():
                button = page.locator(selector).first
                if await button.is_visible():
                    await button.click(timeout=2000)
                    for _ in range(20):
                        field = await locate_input()
                        if field is not None:
                            break
                        await asyncio.sleep(0.1)
                    break
        if field is None:
            raise ValueError("This tab has no usable image upload input. Configure the attachment selectors or use a vision API model.")
        await field.set_input_files({
            "name": "smartcore-screen.png",
            "mimeType": "image/png",
            "buffer": b64decode(attachment["base64"], validate=True),
        }, timeout=5000)
        ready = adapter.get("attachment_ready_selectors") or ()
        if ready:
            await page.locator(", ".join(ready)).first.wait_for(state="visible", timeout=10000)
        else:
            await asyncio.sleep(0.5)

    async def close(self, *, include_persistent: bool = False) -> dict[str, Any]:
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
        if include_persistent:
            await self.close_persistent()
        return self.status()


def _parse_agent_json(raw_text: str) -> dict[str, Any]:
    parsed = parse_tool_json(raw_text, allowed=BROWSER_TOOLS)
    return {**parsed, "action": parsed["tool"]}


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
        f"{TOOL_JSON_FORMAT_RULE} The object must match one of these tools:\n"
        + describe_tools(*BROWSER_TOOLS)
        + "\nNever invent unvisited page contents. Prefer 'done' once you have enough information."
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
