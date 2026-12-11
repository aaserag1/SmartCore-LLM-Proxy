#!/usr/bin/env python3
"""Local Web Chat Bridge (Extension WebSocket + Persistent Playwright + Outbound Webhooks)."""

from __future__ import annotations

import asyncio
from contextlib import suppress
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
import re
from pathlib import Path
import secrets
import sys
import time
from typing import Any, AsyncIterator, Mapping
from urllib.parse import urlparse
import uuid

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from agent_protocol import ChatInputMessage, message_text  # noqa: E402
from browser_agent import BrowserSessionManager, validate_browser_url  # noqa: E402

PROJECT_ROOT = Path(__file__).resolve().parent.parent

DEFAULT_WEB_ADAPTERS: dict[str, dict[str, Any]] = {
    "deepseek": {
        "id": "deepseek",
        "name": "DeepSeek Web",
        "url": "https://chat.deepseek.com",
        "host_patterns": ["chat.deepseek.com"],
        "input_selectors": [
            "textarea#chat-input",
            "textarea[placeholder*='DeepSeek' i]",
            "textarea",
            "[contenteditable='true'][role='textbox']",
        ],
        "send_selectors": [
            "div[role='button'][aria-disabled='false']:has(svg)",
            "button[aria-label*='Send' i]",
            "button[type='submit']",
        ],
        "response_selectors": [
            ".ds-markdown",
            "[data-testid='assistant-message']",
            ".fbb737a4",
        ],
        "stop_selectors": [
            "[aria-label*='Stop' i]",
            "button:has-text('Stop')",
        ],
        "submit_on_enter": True,
        "builtin": True,
    },
    "gemini": {
        "id": "gemini",
        "name": "Gemini Web",
        "url": "https://gemini.google.com/app",
        "host_patterns": ["gemini.google.com"],
        "input_selectors": [
            "rich-textarea div.ql-editor[contenteditable='true']",
            "rich-textarea div[contenteditable='true']",
            "div[contenteditable='true'][role='textbox']",
            "div[contenteditable='true'][aria-label*='prompt' i]",
            "textarea",
            "[contenteditable='true']",
        ],
        "send_selectors": [
            "button.send-button",
            "div.send-button-container button",
            "button[aria-label*='إرسال']",
            "button[aria-label*='Send' i]",
            "button[mattooltip*='إرسال']",
            "button[mattooltip*='Send' i]",
        ],
        "response_selectors": [
            "model-response message-content .markdown",
            "model-response message-content",
            "[id^='model-response-message-content']",
            "response-container message-content",
            ".markdown-main-panel",
            "model-response .model-response-text",
            "message-content .markdown",
            "message-content",
        ],
        "stop_selectors": [
            "button[aria-label*='إيقاف']",
            "button[aria-label*='Stop' i]",
            "button.send-button.stop",
            "mat-icon[fonticon='stop']",
        ],
        "submit_on_enter": True,
        "builtin": True,
    },
    "chatgpt": {
        "id": "chatgpt",
        "name": "ChatGPT Web",
        "url": "https://chatgpt.com",
        "host_patterns": ["chatgpt.com", "chat.openai.com"],
        "input_selectors": [
            "#prompt-textarea",
            "div[contenteditable='true']#prompt-textarea",
            "textarea[data-id='root']",
            "textarea",
        ],
        "send_selectors": [
            "button[data-testid='send-button']",
            "button[aria-label*='Send' i]",
        ],
        "response_selectors": [
            "[data-message-author-role='assistant'] .markdown",
            "[data-message-author-role='assistant']",
        ],
        "stop_selectors": [
            "button[data-testid='stop-button']",
            "button[aria-label*='Stop' i]",
        ],
        "submit_on_enter": True,
        "builtin": True,
    },
    "claude": {
        "id": "claude",
        "name": "Claude Web",
        "url": "https://claude.ai/new",
        "host_patterns": ["claude.ai"],
        "input_selectors": [
            "div[contenteditable='true'].ProseMirror",
            "fieldset div[contenteditable='true']",
            "textarea",
        ],
        "send_selectors": [
            "button[aria-label*='Send' i]",
            "fieldset button[type='button']:not([disabled])",
        ],
        "response_selectors": [
            ".font-claude-response",
            "[data-is-streaming] .font-claude-message",
            ".font-claude-message",
        ],
        "stop_selectors": [
            "button[aria-label*='Stop' i]",
            "[data-is-streaming='true']",
        ],
        "submit_on_enter": True,
        "builtin": True,
    },
    "qwen": {
        "id": "qwen",
        "name": "Qwen Chat",
        "url": "https://chat.qwen.ai",
        "host_patterns": ["chat.qwen.ai", "qianwen.aliyun.com"],
        "input_selectors": [
            "textarea#chat-input",
            "textarea[placeholder*='Ask' i]",
            "textarea",
            "[contenteditable='true']",
        ],
        "send_selectors": [
            "button[id*='send' i]",
            "button[aria-label*='Send' i]",
            "button[type='submit']",
        ],
        "response_selectors": [
            ".qwen-markdown",
            "[class*='assistant' i] .markdown",
            ".markdown-body",
        ],
        "stop_selectors": [
            "button[aria-label*='Stop' i]",
            "[class*='stop' i]",
        ],
        "submit_on_enter": True,
        "builtin": True,
    },
    "huggingchat": {
        "id": "huggingchat",
        "name": "HuggingChat",
        "url": "https://huggingface.co/chat",
        "host_patterns": ["huggingface.co/chat"],
        "input_selectors": [
            "textarea[placeholder*='Ask anything' i]",
            "textarea",
        ],
        "send_selectors": [
            "button[type='submit']",
            "button[name='submit']",
        ],
        "response_selectors": [
            "[data-message-role='assistant'] .prose",
            ".prose",
        ],
        "stop_selectors": [
            "button:has-text('Stop generating')",
        ],
        "submit_on_enter": True,
        "builtin": True,
    },
    "custom": {
        "id": "custom",
        "name": "Generic Web Chat",
        "url": "https://example.com",
        "host_patterns": [],
        "input_selectors": [
            "textarea:not([disabled])",
            "[contenteditable='true'][role='textbox']",
            "div[contenteditable='true']",
            "input[type='text']",
        ],
        "send_selectors": [
            "button[data-testid*='send' i]",
            "button[aria-label*='Send' i]",
            "button[type='submit']",
        ],
        "response_selectors": [
            "[data-message-author-role='assistant']",
            "[data-role='assistant']",
            ".assistant-message",
            ".markdown-body",
            "article",
        ],
        "stop_selectors": [
            "button[data-testid='stop-button']",
            "button[aria-label*='Stop' i]",
        ],
        "submit_on_enter": True,
        "builtin": True,
    },
}

_CHALLENGE_PHRASES = (
    "verify you are human",
    "verify that you are human",
    "checking your browser before accessing",
    "human verification",
    "complete the security check",
    "confirm you're not a robot",
    "i am not a robot",
    "attention required! | cloudflare",
)

_LOGIN_URL_HINTS = (
    "/login",
    "/signin",
    "/sign-in",
    "/auth/",
    "accounts.google.com/",
)


def get_bridge_config_path(project_root: Path | None = None) -> Path:
    data_dir = os.environ.get("SMARTCORE_DATA_DIR", "").strip()
    root = project_root or (Path(data_dir) if data_dir else PROJECT_ROOT)
    return root / ".smartcore" / "bridge_config.json"


def get_extension_dir(project_root: Path = PROJECT_ROOT) -> Path:
    override = os.environ.get("SMARTCORE_EXTENSION_DIR", "").strip()
    candidates = [
        *( [Path(override)] if override else [] ),
        project_root / "extension",
        PROJECT_ROOT / "extension",
        Path(__file__).resolve().parent.parent / "extension",
    ]
    if getattr(sys, "frozen", False):
        exe_parent = Path(sys.executable).resolve().parent
        candidates.extend(
            [
                exe_parent.parent.parent / "extension",
                exe_parent.parent / "extension",
            ]
        )
    for candidate in candidates:
        if (candidate / "manifest.json").is_file():
            return candidate
    return candidates[0]


def detect_site_adapter_id(
    url: str,
    adapters: Mapping[str, Mapping[str, Any]] | None = None,
) -> str:
    """Identify the best matching adapter id for a given tab URL."""
    registry = adapters or DEFAULT_WEB_ADAPTERS
    lower_url = url.strip().lower()
    if not lower_url:
        return "custom"
    parsed = urlparse(lower_url if "://" in lower_url else f"https://{lower_url}")
    host_and_path = f"{parsed.netloc}{parsed.path}"
    for adapter_id, spec in registry.items():
        if adapter_id == "custom":
            continue
        patterns = spec.get("host_patterns") or []
        for pattern in patterns:
            pat = str(pattern).strip().lower()
            if pat and (pat in parsed.netloc or pat in host_and_path):
                return str(adapter_id)
    return "custom"


def detect_human_gate(
    *,
    title: str = "",
    url: str = "",
    body_text: str = "",
    has_password_input: bool = False,
    challenge_markers: list[str] | tuple[str, ...] = (),
) -> tuple[bool, str]:
    """Detect login walls or human verification gates so automation pauses for the user."""
    if challenge_markers:
        return (
            True,
            "Human verification / anti-bot check detected ("
            + ", ".join(str(m) for m in challenge_markers[:3])
            + "). Complete verification directly in the browser window and retry.",
        )

    lowered_title = title.strip().lower()
    lowered_body = body_text[:2500].strip().lower()
    combined = f"{lowered_title}\n{lowered_body}"
    if lowered_title.startswith("just a moment") or (
        "just a moment" in combined and len(lowered_body) < 700
    ):
        return (
            True,
            "Human verification gate detected ('just a moment'). Complete it directly in the browser window and retry.",
        )
    for phrase in _CHALLENGE_PHRASES:
        if phrase in combined:
            return (
                True,
                f"Human verification gate detected ({phrase!r}). Complete it directly in the browser window and retry.",
            )

    if has_password_input:
        return (
            True,
            "Sign-in form detected in this browser tab. Log in directly in the browser window and retry.",
        )

    lowered_url = url.strip().lower()
    if any(hint in lowered_url for hint in _LOGIN_URL_HINTS) and (
        "sign in" in combined or "log in" in combined or "continue with" in combined
    ):
        return (
            True,
            "Authentication page detected. Sign in directly inside your browser tab first.",
        )

    return False, ""


def format_messages_for_web_chat(
    messages: list[ChatInputMessage],
    *,
    send_history: bool = True,
) -> str:
    """Format OpenAI-style chat messages for a single web chat prompt input."""
    system_notes: list[str] = []
    convo: list[tuple[str, str]] = []
    current_request: str | None = None
    snapshot = ""
    snapshot_index = -1
    for message in messages:
        role = str(message.get("role", "user")).strip().lower()
        content = message_text(message.get("content")).strip()
        if not content:
            continue
        if role == "system":
            system_notes.append(content)
        elif role in ("user", "assistant"):
            if role == "user" and content.startswith("User request:\n"):
                request, separator, captured = content.partition("\n\nLocal Machine Snapshot:\n")
                if separator:
                    current_request = request
                    snapshot = captured
                    snapshot_index = len(convo)
                    content = request
            convo.append((role, content))
    if not convo:
        return "\n\n".join(system_notes)

    lines: list[str] = []
    if system_notes:
        lines.append("[System Instructions]\n" + "\n".join(system_notes))
    history_parts: list[str] = []
    budget = 9_000
    if send_history:
        for index in range(len(convo) - 2, max(-1, len(convo) - 8), -1):
            if index == snapshot_index:
                continue
            role, content = convo[index]
            directive = re.sub(r"^(?:```(?:json)?|json)\s*", "", content, flags=re.IGNORECASE)
            if role == "assistant" and re.match(r'^\{\s*"(?:tool|action)"\s*:', directive):
                try:
                    json.JSONDecoder().raw_decode(directive)
                except json.JSONDecodeError:
                    continue
            entry = f"{'User' if role == 'user' else 'Assistant'}: {content}"
            # Keep complete messages. Partial JSON in history can look like a tool call.
            if len(entry) <= budget:
                history_parts.append(entry)
                budget -= len(entry)
    if history_parts:
        lines.append("[Conversation Context]\n" + "\n\n".join(reversed(history_parts)))

    latest = convo[-1][1]
    if current_request is not None:
        observation = f"\n\nLatest instruction or tool result:\n{latest}" if snapshot_index < len(convo) - 1 else ""
        latest = f"{current_request}\n\nLocal Machine Snapshot:\n{snapshot}{observation}"
    if history_parts or snapshot:
        latest = "[Current Request]\n" + latest
    lines.append(latest)
    return "\n\n".join(lines)


def _latest_bridge_attachment(messages: list[ChatInputMessage]) -> dict[str, str] | None:
    for message in reversed(messages):
        content = message.get("content")
        if not isinstance(content, list):
            continue
        for part in reversed(content):
            if not isinstance(part, dict) or part.get("type") != "image_url":
                continue
            image = part.get("image_url")
            url = str(image.get("url", "")) if isinstance(image, dict) else ""
            prefix = "data:image/png;base64,"
            if not url.startswith(prefix) or len(url) > len(prefix) + 11_184_812:
                raise ValueError("The Web Chat Bridge supports one local PNG attachment up to 8 MiB.")
            return {"name": "smartcore-screen.png", "mime_type": "image/png", "base64": url[len(prefix):]}
    return None


class BridgeConfigStore:
    """Persistent settings, pairing token, custom adapters, and outbound webhook config."""

    def __init__(self, config_path: Path | None = None) -> None:
        self.config_path = config_path or get_bridge_config_path()

    def load(self) -> dict[str, Any]:
        default_cfg = {
            "pairing_token": f"scb_{secrets.token_urlsafe(24)}",
            "webhook_url": "",
            "webhook_secret": "",
            "rate_limit_ms": 1500,
            "send_history": True,
            "custom_adapters": {},
        }
        if not self.config_path.is_file():
            self._save_raw(default_cfg)
            return default_cfg

        try:
            loaded = json.loads(self.config_path.read_text(encoding="utf-8"))
        except OSError:
            # Transient read failure (e.g. file briefly locked on Windows): never
            # overwrite the user's pairing token, adapters and webhook on it.
            return default_cfg
        except json.JSONDecodeError:
            # Genuinely corrupt: keep a copy for recovery before resetting.
            backup = self.config_path.with_suffix(
                f".corrupt-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}.json"
            )
            try:
                os.replace(self.config_path, backup)
            except OSError:
                return default_cfg
            self._save_raw(default_cfg)
            return default_cfg

        if not isinstance(loaded, dict):
            loaded = {}
        merged = {**default_cfg, **loaded}
        if not str(merged.get("pairing_token", "")).strip():
            merged["pairing_token"] = default_cfg["pairing_token"]
            self._save_raw(merged)
        if not isinstance(merged.get("custom_adapters"), dict):
            merged["custom_adapters"] = {}
        merged["rate_limit_ms"] = max(250, min(int(merged.get("rate_limit_ms", 1500)), 30000))
        merged["send_history"] = bool(merged.get("send_history", True))
        return merged

    def _save_raw(self, payload: dict[str, Any]) -> None:
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        # Atomic replace so a crash mid-write cannot leave a truncated config
        # (which load() would otherwise treat as corrupt).
        tmp_path = self.config_path.with_name(
            f".{self.config_path.name}.{uuid.uuid4().hex[:8]}.tmp"
        )
        try:
            tmp_path.write_text(
                json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
            os.replace(tmp_path, self.config_path)
        finally:
            tmp_path.unlink(missing_ok=True)

    def update(self, patch: dict[str, Any]) -> dict[str, Any]:
        current = self.load()
        if "webhook_url" in patch:
            raw_url = str(patch["webhook_url"] or "").strip()
            current["webhook_url"] = validate_browser_url(raw_url) if raw_url else ""
        if "webhook_secret" in patch:
            current["webhook_secret"] = str(patch["webhook_secret"] or "").strip()
        if "rate_limit_ms" in patch and patch["rate_limit_ms"] is not None:
            current["rate_limit_ms"] = max(250, min(int(patch["rate_limit_ms"]), 30000))
        if "send_history" in patch and patch["send_history"] is not None:
            current["send_history"] = bool(patch["send_history"])
        self._save_raw(current)
        return current

    def rotate_token(self) -> str:
        current = self.load()
        token = f"scb_{secrets.token_urlsafe(24)}"
        current["pairing_token"] = token
        self._save_raw(current)
        return token

    def verify_token(self, candidate: str | None) -> bool:
        if not candidate:
            return False
        expected = str(self.load().get("pairing_token", "")).strip()
        if not expected:
            return False
        return hmac.compare_digest(expected, candidate.strip())

    def get_adapters(self) -> dict[str, dict[str, Any]]:
        cfg = self.load()
        merged = {k: dict(v) for k, v in DEFAULT_WEB_ADAPTERS.items()}
        for adapter_id, custom_spec in cfg.get("custom_adapters", {}).items():
            if not isinstance(custom_spec, dict):
                continue
            clean_id = str(adapter_id).strip().lower()
            if not clean_id:
                continue
            base = dict(merged.get(clean_id, DEFAULT_WEB_ADAPTERS["custom"]))
            base.update(custom_spec)
            base["id"] = clean_id
            base["builtin"] = clean_id in DEFAULT_WEB_ADAPTERS
            merged[clean_id] = base
        return merged

    def save_adapter(self, adapter_id: str, spec: dict[str, Any]) -> dict[str, dict[str, Any]]:
        clean_id = "".join(
            ch for ch in adapter_id.strip().lower() if ch.isalnum() or ch in ("-", "_")
        )
        if not clean_id:
            raise ValueError("Adapter ID must contain letters or digits.")
        current = self.load()
        custom = dict(current.get("custom_adapters", {}))
        existing = dict(
            DEFAULT_WEB_ADAPTERS.get(clean_id, DEFAULT_WEB_ADAPTERS["custom"])
        )
        existing.update(custom.get(clean_id, {}))
        url_val = str(spec.get("url") or existing.get("url") or "https://example.com").strip()
        existing.update(
            {
                "id": clean_id,
                "name": str(spec.get("name") or existing.get("name") or clean_id).strip(),
                "url": validate_browser_url(url_val),
                "host_patterns": [
                    str(p).strip()
                    for p in (spec.get("host_patterns") or existing.get("host_patterns") or [])
                    if str(p).strip()
                ],
                "input_selectors": [
                    str(s).strip()
                    for s in (spec.get("input_selectors") or existing.get("input_selectors") or [])
                    if str(s).strip()
                ],
                "send_selectors": [
                    str(s).strip()
                    for s in (spec.get("send_selectors") or existing.get("send_selectors") or [])
                    if str(s).strip()
                ],
                "response_selectors": [
                    str(s).strip()
                    for s in (spec.get("response_selectors") or existing.get("response_selectors") or [])
                    if str(s).strip()
                ],
                "stop_selectors": [
                    str(s).strip()
                    for s in (spec.get("stop_selectors") or existing.get("stop_selectors") or [])
                    if str(s).strip()
                ],
                "submit_on_enter": bool(spec.get("submit_on_enter", existing.get("submit_on_enter", True))),
            }
        )
        for field_name in ("attachment_input_selectors", "attachment_button_selectors", "attachment_ready_selectors"):
            if field_name in spec:
                existing[field_name] = [str(value).strip() for value in spec[field_name] if str(value).strip()]
        if "single_container" in spec:
            existing["single_container"] = bool(spec["single_container"])
        custom[clean_id] = existing
        current["custom_adapters"] = custom
        self._save_raw(current)
        return self.get_adapters()


@dataclass
class BridgeTabState:
    tab_id: str
    conn_id: str
    title: str
    url: str
    adapter_id: str
    enabled: bool = True
    status: str = "ready"
    last_error: str = ""
    image_attachments: bool = False
    updated_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    @property
    def target_id(self) -> str:
        return f"ext:{self.tab_id}"

    @property
    def model_id(self) -> str:
        return f"bridge/{self.target_id}"

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.target_id,
            "model_id": self.model_id,
            "source": "extension",
            "tab_id": self.tab_id,
            "conn_id": self.conn_id,
            "title": self.title,
            "url": self.url,
            "adapter_id": self.adapter_id,
            "enabled": self.enabled,
            "status": self.status,
            "last_error": self.last_error,
            "image_attachments": self.image_attachments,
            "updated_at": self.updated_at,
        }


@dataclass
class PendingBridgePrompt:
    conn_id: str
    tab_id: str
    queue: asyncio.Queue[dict[str, Any]] = field(default_factory=asyncio.Queue)


class WebBridgeManager:
    """Coordinate Chrome/Edge Extension tabs, Persistent Playwright sessions, and Webhooks."""

    def __init__(
        self,
        *,
        browser_manager: BrowserSessionManager,
        config_path: Path | None = None,
        project_root: Path = PROJECT_ROOT,
    ) -> None:
        self.browser_manager = browser_manager
        self.project_root = project_root
        self.store = BridgeConfigStore(config_path or get_bridge_config_path(project_root))
        self._connections: dict[str, Any] = {}
        self._tabs: dict[str, BridgeTabState] = {}
        self._pending: dict[str, PendingBridgePrompt] = {}
        self._target_locks: dict[str, asyncio.Lock] = {}
        self._last_sent_at: dict[str, float] = {}
        self._events: deque[dict[str, Any]] = deque(maxlen=40)
        self._pw_adapter_id: str = "deepseek"
        self._pw_status: str = "idle"
        self._pw_error: str = ""

    def _record_event(self, event_type: str, summary: str, *, ok: bool = True) -> None:
        self._events.appendleft(
            {
                "id": uuid.uuid4().hex[:10],
                "type": event_type,
                "summary": summary,
                "ok": ok,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
        )

    def _lock_for(self, target_id: str) -> asyncio.Lock:
        lock = self._target_locks.get(target_id)
        if lock is None:
            lock = asyncio.Lock()
            self._target_locks[target_id] = lock
        return lock

    async def register_connection(self, conn_id: str, websocket: Any) -> None:
        self._connections[conn_id] = websocket
        self._record_event("extension_connected", f"Browser extension client {conn_id} connected.")

    async def unregister_connection(self, conn_id: str) -> None:
        self._connections.pop(conn_id, None)
        for pending in self._pending.values():
            if pending.conn_id == conn_id:
                pending.queue.put_nowait({"type": "prompt_error", "message": "Browser extension disconnected before the reply completed."})
        removed_ids = [
            tid for tid, tab in self._tabs.items() if tab.conn_id == conn_id
        ]
        for tid in removed_ids:
            self._tabs.pop(tid, None)
        if removed_ids:
            self._record_event(
                "extension_disconnected",
                f"Extension {conn_id} disconnected ({len(removed_ids)} tab(s) cleared).",
                ok=False,
            )

    def handle_ws_message(self, conn_id: str, payload: dict[str, Any]) -> None:
        msg_type = str(payload.get("type", "")).strip()
        if msg_type == "register_tabs":
            adapters = self.store.get_adapters()
            tabs_raw = payload.get("tabs") or []
            previous = {tab.tab_id: tab for tab in self._tabs.values() if tab.conn_id == conn_id}
            refreshed: set[str] = set()
            if isinstance(tabs_raw, list):
                for item in tabs_raw:
                    if not isinstance(item, dict):
                        continue
                    raw_tab_id = str(item.get("tab_id") or "").strip()
                    url = str(item.get("url") or "").strip()
                    if not raw_tab_id or not url:
                        continue
                    detected_id = detect_site_adapter_id(url, adapters)
                    raw_adapter = str(item.get("adapter_id") or "").strip().lower()
                    if item.get("manual_adapter") and raw_adapter in adapters:
                        adapter_id = raw_adapter
                    elif detected_id != "custom":
                        adapter_id = detected_id
                    else:
                        adapter_id = raw_adapter if raw_adapter in adapters else "custom"
                    title = str(item.get("title") or url)[:120]
                    tab = previous.get(raw_tab_id) or BridgeTabState(raw_tab_id, conn_id, title, url, adapter_id)
                    tab.title, tab.url, tab.adapter_id = title, url, adapter_id
                    tab.enabled = bool(item.get("enabled", True))
                    tab.image_attachments = payload.get("image_attachments") is True
                    refreshed.add(raw_tab_id)
                    self._tabs[tab.target_id] = tab
            for tab_id, tab in previous.items():
                if tab_id not in refreshed and self._tabs.get(tab.target_id) is tab:
                    self._tabs.pop(tab.target_id)
            for pending in self._pending.values():
                if pending.conn_id == conn_id and pending.tab_id not in refreshed:
                    pending.queue.put_nowait({
                        "type": "prompt_error", "cancel_local": True,
                        "message": "The paired browser tab was closed or detached before the reply completed.",
                    })
            return

        if msg_type in (
            "prompt_delta",
            "prompt_progress",
            "prompt_replace",
            "prompt_done",
            "prompt_needs_human",
            "prompt_error",
        ):
            request_id = str(payload.get("request_id") or "").strip()
            pending = self._pending.get(request_id)
            if pending is not None and pending.conn_id == conn_id:
                pending.queue.put_nowait(payload)

    async def toggle_tab(self, target_id: str, enabled: bool) -> dict[str, Any]:
        tab = self._tabs.get(target_id)
        if tab is None:
            raise ValueError(f"Bridge tab {target_id!r} is not connected.")
        tab.enabled = bool(enabled)
        tab.updated_at = datetime.now(timezone.utc).isoformat()
        # The extension's storage is the source of truth: every register_tabs
        # snapshot rebuilds tabs from it, so persist the toggle there too or
        # the next snapshot silently re-enables a paused tab.
        ws = self._connections.get(tab.conn_id)
        if ws is not None:
            try:
                await ws.send_json(
                    {"type": "set_tab_enabled", "tab_id": tab.tab_id, "enabled": tab.enabled}
                )
            except Exception:
                pass
        return tab.to_dict()

    def list_targets(self) -> list[dict[str, Any]]:
        targets: list[dict[str, Any]] = []
        for tab in self._tabs.values():
            targets.append(tab.to_dict())

        pw = self.browser_manager.persistent_status()
        if pw.get("active"):
            adapters = self.store.get_adapters()
            detected = detect_site_adapter_id(pw.get("url", ""), adapters)
            adapter_id = self._pw_adapter_id if self._pw_adapter_id in adapters else detected
            targets.append(
                {
                    "id": f"pw:{adapter_id}",
                    "model_id": f"bridge/pw:{adapter_id}",
                    "source": "playwright",
                    "tab_id": "persistent",
                    "conn_id": "playwright",
                    "title": pw.get("title") or f"Playwright ({adapter_id})",
                    "url": pw.get("url", ""),
                    "adapter_id": adapter_id,
                    "enabled": True,
                    "status": self._pw_status,
                    "last_error": self._pw_error,
                    "updated_at": pw.get("updated_at", ""),
                }
            )
        return targets

    def get_available_bridge_models(self) -> list[str]:
        targets = [t for t in self.list_targets() if t.get("enabled", True)]
        if not targets:
            return []
        models = ["bridge/auto"]
        for t in targets:
            mid = str(t["model_id"])
            if mid not in models:
                models.append(mid)
        return models

    def status(self, *, studio_port: int = 4010) -> dict[str, Any]:
        cfg = self.store.load()
        adapters = self.store.get_adapters()
        targets = self.list_targets()
        pw_state = self.browser_manager.persistent_status()
        pw_state["adapter_id"] = self._pw_adapter_id
        pw_state["bridge_status"] = self._pw_status
        pw_state["last_error"] = self._pw_error

        return {
            "pairing_token": cfg["pairing_token"],
            "ws_url": f"ws://127.0.0.1:{studio_port}/api/bridge/ws",
            "extension_dir": str(get_extension_dir(self.project_root)),
            "webhook_url": cfg.get("webhook_url", ""),
            "webhook_secret_configured": bool(cfg.get("webhook_secret")),
            "rate_limit_ms": cfg["rate_limit_ms"],
            "send_history": cfg["send_history"],
            "connected_extensions": len(self._connections),
            "targets": targets,
            "bridge_models": self.get_available_bridge_models(),
            "playwright": pw_state,
            "adapters": list(adapters.values()),
            "recent_events": list(self._events),
        }

    async def open_persistent_session(
        self,
        *,
        adapter_id: str = "deepseek",
        url: str | None = None,
    ) -> dict[str, Any]:
        adapters = self.store.get_adapters()
        chosen_id = adapter_id.strip().lower() or "custom"
        adapter = adapters.get(chosen_id, adapters["custom"])
        target_url = (url or "").strip() or str(adapter["url"])
        state = await self.browser_manager.open_persistent(target_url)
        detected = detect_site_adapter_id(state.get("url", target_url), adapters)
        self._pw_adapter_id = chosen_id if chosen_id != "custom" else detected
        self._pw_status = "ready"
        self._pw_error = ""
        self._record_event("playwright_opened", f"Persistent browser opened {state.get('url', target_url)}.")
        return {**state, "adapter_id": self._pw_adapter_id}

    async def close_persistent_session(self) -> dict[str, Any]:
        state = await self.browser_manager.close_persistent()
        self._pw_status = "idle"
        self._pw_error = ""
        self._record_event("playwright_closed", "Persistent bridge browser closed (profile kept).")
        return state

    def _resolve_target(self, requested_model: str) -> dict[str, Any]:
        name = requested_model.strip()
        if name.startswith("bridge/"):
            selector = name[len("bridge/") :].strip()
        else:
            selector = name

        enabled_targets = [t for t in self.list_targets() if t.get("enabled", True)]
        if not enabled_targets:
            raise RuntimeError(
                "No Web Chat Bridge tab is active. Pair a tab in the SmartCore Browser Extension or open a Playwright Web Chat window first."
            )

        if not selector or selector == "auto":
            # Prefer ready extension tabs first, then persistent Playwright session
            ext_ready = [
                t for t in enabled_targets if t["source"] == "extension" and t["status"] == "ready"
            ]
            if ext_ready:
                return ext_ready[0]
            return enabled_targets[0]

        for t in enabled_targets:
            if t["id"] == selector or t["model_id"] == name:
                return t
        for t in enabled_targets:
            if t["adapter_id"] == selector:
                return t

        raise RuntimeError(
            f"Requested bridge target {requested_model!r} is not connected or paused."
        )

    async def dispatch_webhook(self, event_name: str, payload: dict[str, Any]) -> None:
        cfg = self.store.load()
        webhook_url = str(cfg.get("webhook_url") or "").strip()
        if not webhook_url:
            return
        try:
            import httpx

            body_dict = {
                "event": event_name,
                "timestamp": datetime.now(timezone.utc).isoformat(),
                **payload,
            }
            raw_bytes = json.dumps(body_dict, ensure_ascii=False).encode("utf-8")
            headers = {"Content-Type": "application/json"}
            secret = str(cfg.get("webhook_secret") or "").strip()
            if secret:
                sig = hmac.new(secret.encode("utf-8"), raw_bytes, hashlib.sha256).hexdigest()
                headers["X-SmartCore-Signature"] = f"sha256={sig}"

            parsed_wh = urlparse(webhook_url)
            is_loopback = (parsed_wh.hostname or "").lower() in ("127.0.0.1", "localhost", "::1")
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(10.0, connect=3.0),
                trust_env=not is_loopback,
            ) as client:
                resp = await client.post(webhook_url, content=raw_bytes, headers=headers)
            self._record_event(
                "webhook_sent",
                f"Webhook {event_name} -> {webhook_url} (HTTP {resp.status_code})",
                ok=200 <= resp.status_code < 300,
            )
        except Exception as exc:
            self._record_event(
                "webhook_failed",
                f"Webhook {event_name} failed: {type(exc).__name__}: {exc}",
                ok=False,
            )

    async def stream_prompt(
        self,
        *,
        requested_model: str,
        messages: list[ChatInputMessage],
        timeout_s: float = 120.0,
    ) -> AsyncIterator[dict[str, Any]]:
        """Route a chat prompt to an active Extension tab or Persistent Playwright chat."""
        cfg = self.store.load()
        adapters = self.store.get_adapters()
        try:
            target = self._resolve_target(requested_model)
            attachment = _latest_bridge_attachment(messages)
        except (RuntimeError, ValueError) as exc:
            yield {"type": "error", "message": str(exc)}
            return

        prompt = format_messages_for_web_chat(
            messages,
            send_history=bool(cfg.get("send_history", True)),
        )
        if not prompt:
            yield {"type": "error", "message": "Prompt cannot be empty."}
            return

        target_id = str(target["id"])
        adapter_id = str(target.get("adapter_id") or "custom")
        adapter = adapters.get(adapter_id, adapters["custom"])
        rate_limit_s = float(cfg.get("rate_limit_ms", 1500)) / 1000.0

        async with self._lock_for(target_id):
            last_t = self._last_sent_at.get(target_id, 0.0)
            wait_s = rate_limit_s - (time.monotonic() - last_t)
            if wait_s > 0:
                await asyncio.sleep(wait_s)

            t0 = time.perf_counter()
            yield {
                "type": "meta",
                "model_used": target["model_id"],
                "provider": "web_bridge",
                "key_label": target_id,
                "is_fallback": False,
            }

            if target["source"] == "extension":
                tab_state = self._tabs.get(target_id)
                conn_id = str(target["conn_id"])
                ws = self._connections.get(conn_id)
                if ws is None or tab_state is None or tab_state.conn_id != conn_id or not tab_state.enabled:
                    yield {
                        "type": "error",
                        "message": "The paired browser tab became unavailable before the prompt was sent.",
                    }
                    return
                if attachment and not tab_state.image_attachments:
                    yield {
                        "type": "error",
                        "message": "Reload the updated SmartCore extension and reconnect the tab to send screen images.",
                    }
                    return

                request_id = uuid.uuid4().hex[:14]
                pending = PendingBridgePrompt(conn_id, str(target["tab_id"]))
                self._pending[request_id] = pending
                tab_state.status = "busy"

                accumulated = ""
                finished = False
                try:
                    request = {
                        "type": "prompt_request",
                        "request_id": request_id,
                        "tab_id": pending.tab_id,
                        "tab_url": target["url"],
                        "adapter": adapter,
                        "prompt": prompt,
                        "timeout_ms": round(timeout_s * 1000),
                    }
                    if attachment:
                        request["attachment"] = attachment
                    await ws.send_json(request)
                    # The tab enforces timeout_ms itself and then reports a final
                    # reply or a specific error; give that report time to arrive.
                    deadline = time.monotonic() + timeout_s + 10.0
                    while True:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            raise TimeoutError("Timed out waiting for response from browser tab.")
                        step_timeout = min(remaining, 32.0 if not accumulated else 45.0)
                        msg = await asyncio.wait_for(pending.queue.get(), timeout=step_timeout)
                        mtype = str(msg.get("type", ""))
                        if mtype == "prompt_progress":
                            # Heartbeat from the tab's poll loop (sent every ~5s
                            # while it waits): the next wait_for restarts its step timeout.
                            continue
                        if mtype == "prompt_delta":
                            piece = str(msg.get("content") or "")
                            if piece:
                                accumulated += piece
                                yield {"type": "delta", "content": piece}
                        elif mtype == "prompt_replace":
                            replaced = str(msg.get("content") or "")
                            if replaced:
                                accumulated = replaced
                                yield {"type": "replace", "content": accumulated}
                        elif mtype == "prompt_done":
                            finished = True
                            final_text = str(msg.get("content") or accumulated)
                            if not final_text:
                                raise RuntimeError("The browser returned an empty reply.")
                            if final_text != accumulated:
                                if len(final_text) > len(accumulated) and final_text.startswith(accumulated):
                                    extra = final_text[len(accumulated) :]
                                    accumulated = final_text
                                    yield {"type": "delta", "content": extra}
                                else:
                                    accumulated = final_text
                                    yield {"type": "replace", "content": accumulated}
                            latency_ms = (time.perf_counter() - t0) * 1000.0
                            self._last_sent_at[target_id] = time.monotonic()
                            if tab_state:
                                tab_state.status = "ready"
                                tab_state.last_error = ""
                            self._record_event(
                                "bridge_chat_ok",
                                f"{target['model_id']} replied ({len(accumulated)} chars, {round(latency_ms)}ms).",
                            )
                            await self.dispatch_webhook(
                                "chat.completed",
                                {
                                    "target_id": target_id,
                                    "model": target["model_id"],
                                    "prompt_preview": prompt[:240],
                                    "response": accumulated,
                                    "latency_ms": round(latency_ms, 1),
                                },
                            )
                            yield {
                                "type": "done",
                                "content": accumulated,
                                "model_used": target["model_id"],
                                "provider": "web_bridge",
                                "key_label": target_id,
                                "is_fallback": False,
                                "latency_ms": round(latency_ms, 1),
                                "total_tokens": 0,
                            }
                            return
                        elif mtype == "prompt_needs_human":
                            finished = True
                            reason = str(
                                msg.get("message")
                                or "Login or human verification is required in the browser tab."
                            )
                            if tab_state:
                                tab_state.status = "needs_human_action"
                                tab_state.last_error = reason
                            self._record_event("bridge_needs_human", reason, ok=False)
                            await self.dispatch_webhook(
                                "bridge.needs_human",
                                {"target_id": target_id, "reason": reason},
                            )
                            yield {"type": "error", "message": reason}
                            return
                        elif mtype == "prompt_error":
                            finished = not msg.get("cancel_local", False)
                            err = str(msg.get("message") or "Extension bridge failed.")
                            if tab_state:
                                tab_state.status = "error"
                                tab_state.last_error = err
                            self._record_event("bridge_error", err, ok=False)
                            yield {"type": "error", "message": err}
                            return
                except asyncio.TimeoutError:
                    err_msg = (
                        f"Timed out waiting for a reply from browser tab ({adapter_id}). "
                        "Make sure the tab is open, signed in, and uses the matching site adapter in the Extension. "
                        "If it keeps happening, reload the SmartCore extension and the chat tab."
                    )
                    if tab_state:
                        tab_state.status = "error"
                        tab_state.last_error = err_msg
                    self._record_event("bridge_timeout", err_msg, ok=False)
                    yield {"type": "error", "message": err_msg}
                    return
                except Exception as exc:
                    detail = str(exc).strip() or type(exc).__name__
                    err_msg = f"Extension bridge error: {detail}"
                    if tab_state:
                        tab_state.status = "error"
                        tab_state.last_error = err_msg
                    self._record_event("bridge_error", err_msg, ok=False)
                    yield {"type": "error", "message": err_msg}
                    return
                finally:
                    self._pending.pop(request_id, None)
                    if tab_state and tab_state.status == "busy":
                        tab_state.status = "ready"
                    if not finished and self._connections.get(conn_id) is ws:
                        with suppress(Exception):
                            await asyncio.shield(ws.send_json({"type": "prompt_cancel", "request_id": request_id}))

            # Persistent Playwright Web Chat path
            self._pw_status = "busy"
            accumulated = ""
            try:
                async for ev in self.browser_manager.prompt_persistent_chat(
                    prompt=prompt,
                    adapter=adapter,
                    timeout_s=timeout_s,
                    gate_detector=detect_human_gate,
                    attachment=attachment,
                ):
                    if ev["type"] == "delta":
                        piece = str(ev.get("content") or "")
                        if piece:
                            accumulated += piece
                            yield {"type": "delta", "content": piece}
                    elif ev["type"] == "replace":
                        accumulated = str(ev.get("content") or "")
                        yield {"type": "replace", "content": accumulated}
                    elif ev["type"] == "done":
                        accumulated = str(ev.get("content") or accumulated)
                        latency_ms = (time.perf_counter() - t0) * 1000.0
                        self._last_sent_at[target_id] = time.monotonic()
                        self._pw_status = "ready"
                        self._pw_error = ""
                        self._record_event(
                            "bridge_chat_ok",
                            f"{target['model_id']} replied ({len(accumulated)} chars, {round(latency_ms)}ms).",
                        )
                        await self.dispatch_webhook(
                            "chat.completed",
                            {
                                "target_id": target_id,
                                "model": target["model_id"],
                                "prompt_preview": prompt[:240],
                                "response": accumulated,
                                "latency_ms": round(latency_ms, 1),
                            },
                        )
                        yield {
                            "type": "done",
                            "content": accumulated,
                            "model_used": target["model_id"],
                            "provider": "web_bridge",
                            "key_label": target_id,
                            "is_fallback": False,
                            "latency_ms": round(latency_ms, 1),
                            "total_tokens": 0,
                        }
                        return
                    elif ev["type"] == "error":
                        code = str(ev.get("code") or "error")
                        msg = str(ev.get("message") or "Playwright bridge error.")
                        self._pw_status = (
                            "needs_human_action" if code == "needs_human_action" else "error"
                        )
                        self._pw_error = msg
                        self._record_event("bridge_" + code, msg, ok=False)
                        if code == "needs_human_action":
                            await self.dispatch_webhook(
                                "bridge.needs_human",
                                {"target_id": target_id, "reason": msg},
                            )
                        yield {"type": "error", "message": msg}
                        return
            except Exception as exc:
                self._pw_status = "error"
                self._pw_error = str(exc)
                self._record_event("bridge_error", str(exc), ok=False)
                yield {"type": "error", "message": str(exc)}
                return
            finally:
                if self._pw_status == "busy":
                    self._pw_status = "ready"
