#!/usr/bin/env python3
"""Chat persistence and multi-provider streaming engine for SmartCore Studio."""

from __future__ import annotations

from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sqlite3
import sys
import time
from typing import Any, AsyncIterator, Mapping
import uuid

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from agent_protocol import ChatInputMessage  # noqa: E402
from check_config import (  # noqa: E402
    collect_environment_references,
    read_config,
    resolve_provider_keys,
)
from metrics_callback import SmartCoreMetricsLogger  # noqa: E402

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_CHAT_DB = PROJECT_ROOT / ".smartcore" / "chat.db"

PROVIDER_OPENAI_BASES: dict[str, str] = {
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
    "deepseek": "https://api.deepseek.com",
    "groq": "https://api.groq.com/openai/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "openai": "https://api.openai.com/v1",
}

_CHAT_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    model TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    model_requested TEXT NOT NULL DEFAULT '',
    model_used TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT '',
    key_label TEXT NOT NULL DEFAULT '',
    is_fallback INTEGER NOT NULL DEFAULT 0,
    latency_ms REAL NOT NULL DEFAULT 0.0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation
    ON messages(conversation_id, created_at);
"""


def get_chat_db_path() -> Path:
    override = os.environ.get("SMARTCORE_CHAT_DB", "").strip()
    if override:
        return Path(override)
    data_dir = os.environ.get("SMARTCORE_DATA_DIR", "").strip()
    base = Path(data_dir) if data_dir else PROJECT_ROOT
    return base / ".smartcore" / "chat.db"


class ChatStore:
    """SQLite-backed local conversation and message store."""

    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or get_chat_db_path()
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=5.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn

    def _init_db(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as conn:
            with conn:
                conn.execute("PRAGMA journal_mode=WAL;")
                conn.executescript(_CHAT_SCHEMA_SQL)
                cols = {
                    row["name"]
                    for row in conn.execute("PRAGMA table_info(messages)").fetchall()
                }
                if "meta_json" not in cols:
                    conn.execute(
                        "ALTER TABLE messages ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'"
                    )

    def list_conversations(self) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            rows = conn.execute(
                """
                SELECT c.id, c.title, c.model, c.created_at, c.updated_at,
                       COUNT(m.id) AS message_count
                FROM conversations c
                LEFT JOIN messages m ON m.conversation_id = c.id
                GROUP BY c.id
                ORDER BY c.updated_at DESC
                """
            ).fetchall()
        return [dict(row) for row in rows]

    def create_conversation(
        self, *, title: str = "New Chat", model: str = "smart-core"
    ) -> dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        conv_id = uuid.uuid4().hex[:12]
        clean_title = title.strip() or "New Chat"
        with closing(self._connect()) as conn:
            with conn:
                conn.execute(
                    """
                    INSERT INTO conversations (id, title, model, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (conv_id, clean_title, model, now, now),
                )
        return {
            "id": conv_id,
            "title": clean_title,
            "model": model,
            "created_at": now,
            "updated_at": now,
            "message_count": 0,
        }

    def get_conversation(self, conv_id: str) -> dict[str, Any] | None:
        with closing(self._connect()) as conn:
            conv = conn.execute(
                "SELECT id, title, model, created_at, updated_at FROM conversations WHERE id = ?",
                (conv_id,),
            ).fetchone()
            if conv is None:
                return None
            messages = conn.execute(
                """
                SELECT id, conversation_id, role, content, model_requested,
                       model_used, provider, key_label, is_fallback,
                       latency_ms, total_tokens, meta_json, created_at
                FROM messages
                WHERE conversation_id = ?
                ORDER BY created_at ASC, rowid ASC
                """,
                (conv_id,),
            ).fetchall()
        result = dict(conv)
        parsed_msgs: list[dict[str, Any]] = []
        for row in messages:
            item = dict(row)
            raw_meta = item.pop("meta_json", "{}") or "{}"
            try:
                item["meta"] = json.loads(raw_meta)
            except json.JSONDecodeError:
                item["meta"] = {}
            parsed_msgs.append(item)
        result["messages"] = parsed_msgs
        return result

    def update_conversation(
        self, conv_id: str, *, title: str | None = None, model: str | None = None
    ) -> bool:
        fields: list[str] = []
        values: list[Any] = []
        if title is not None:
            fields.append("title = ?")
            values.append(title.strip() or "New Chat")
        if model is not None:
            fields.append("model = ?")
            values.append(model)
        if not fields:
            return False
        fields.append("updated_at = ?")
        values.append(datetime.now(timezone.utc).isoformat())
        values.append(conv_id)
        with closing(self._connect()) as conn:
            with conn:
                cur = conn.execute(
                    f"UPDATE conversations SET {', '.join(fields)} WHERE id = ?",
                    values,
                )
                return cur.rowcount > 0

    def delete_conversation(self, conv_id: str) -> bool:
        with closing(self._connect()) as conn:
            with conn:
                cur = conn.execute(
                    "DELETE FROM conversations WHERE id = ?", (conv_id,)
                )
                return cur.rowcount > 0

    def add_message(
        self,
        conv_id: str,
        *,
        role: str,
        content: str,
        model_requested: str = "",
        model_used: str = "",
        provider: str = "",
        key_label: str = "",
        is_fallback: bool = False,
        latency_ms: float = 0.0,
        total_tokens: int = 0,
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat()
        msg_id = uuid.uuid4().hex[:14]
        meta_obj = meta if isinstance(meta, dict) else {}
        meta_raw = json.dumps(meta_obj, ensure_ascii=False)
        with closing(self._connect()) as conn:
            with conn:
                conn.execute(
                    """
                    INSERT INTO messages (
                        id, conversation_id, role, content, model_requested,
                        model_used, provider, key_label, is_fallback,
                        latency_ms, total_tokens, meta_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        msg_id,
                        conv_id,
                        role,
                        content,
                        model_requested,
                        model_used,
                        provider,
                        key_label,
                        int(bool(is_fallback)),
                        round(latency_ms, 1),
                        int(total_tokens),
                        meta_raw,
                        now,
                    ),
                )
                conn.execute(
                    "UPDATE conversations SET updated_at = ? WHERE id = ?",
                    (now, conv_id),
                )
        return {
            "id": msg_id,
            "conversation_id": conv_id,
            "role": role,
            "content": content,
            "model_requested": model_requested,
            "model_used": model_used,
            "provider": provider,
            "key_label": key_label,
            "is_fallback": int(bool(is_fallback)),
            "latency_ms": round(latency_ms, 1),
            "total_tokens": int(total_tokens),
            "meta": meta_obj,
            "created_at": now,
        }


@dataclass(frozen=True)
class ChatTarget:
    """Resolved upstream model & credential candidate."""

    model_group: str
    provider: str
    upstream_model: str
    api_base: str
    api_key: str
    key_label: str
    is_fallback: bool


def _provider_and_model(litellm_model: str) -> tuple[str, str]:
    if "/" in litellm_model:
        provider, upstream = litellm_model.split("/", 1)
        return provider.strip().lower(), upstream.strip()
    return "openai", litellm_model.strip()


def resolve_chat_targets(
    config: dict[str, Any],
    requested_model: str,
    environ: Mapping[str, str],
    *,
    preferred_provider: str | None = None,
    preferred_key_index: int | None = None,
) -> list[ChatTarget]:
    """Build ordered primary + fallback targets for a chat request."""
    model_groups: dict[str, list[dict[str, Any]]] = {}
    for dep in config.get("model_list", []):
        if not isinstance(dep, dict):
            continue
        name = str(dep.get("model_name", "")).strip()
        if name:
            model_groups.setdefault(name, []).append(dep)

    fallback_chain: list[tuple[str, bool]] = [(requested_model, False)]
    router_settings = config.get("router_settings", {})
    if isinstance(router_settings, dict):
        for entry in router_settings.get("fallbacks", []):
            if isinstance(entry, dict) and requested_model in entry:
                for target_group in entry[requested_model] or []:
                    if target_group not in [g for g, _ in fallback_chain]:
                        fallback_chain.append((str(target_group), True))

    targets: list[ChatTarget] = []
    for group_name, is_fallback in fallback_chain:
        for dep in model_groups.get(group_name, []):
            params = dep.get("litellm_params")
            if not isinstance(params, dict):
                continue
            provider, upstream_model = _provider_and_model(str(params.get("model", "")))
            api_base = str(params.get("api_base") or PROVIDER_OPENAI_BASES.get(provider, ""))
            if not api_base:
                continue

            refs = sorted(collect_environment_references({"api_key": params.get("api_key")}))
            if not refs:
                continue
            keys = resolve_provider_keys(refs[0], environ)
            if not keys:
                continue

            indexed = list(enumerate(keys, start=1))
            if (
                preferred_key_index is not None
                and (preferred_provider is None or preferred_provider == provider)
                and 1 <= preferred_key_index <= len(indexed)
            ):
                chosen = indexed.pop(preferred_key_index - 1)
                indexed.insert(0, chosen)

            for slot, key_val in indexed:
                targets.append(
                    ChatTarget(
                        model_group=group_name,
                        provider=provider,
                        upstream_model=upstream_model,
                        api_base=api_base.rstrip("/"),
                        api_key=key_val,
                        key_label=f"{provider}#{slot}",
                        is_fallback=is_fallback,
                    )
                )

    if preferred_provider:
        matching = [t for t in targets if t.provider == preferred_provider]
        others = [t for t in targets if t.provider != preferred_provider]
        if matching:
            targets = [
                ChatTarget(
                    model_group=t.model_group,
                    provider=t.provider,
                    upstream_model=t.upstream_model,
                    api_base=t.api_base,
                    api_key=t.api_key,
                    key_label=t.key_label,
                    is_fallback=False if idx == 0 else t.is_fallback,
                )
                for idx, t in enumerate(matching)
            ] + [
                ChatTarget(
                    model_group=t.model_group,
                    provider=t.provider,
                    upstream_model=t.upstream_model,
                    api_base=t.api_base,
                    api_key=t.api_key,
                    key_label=t.key_label,
                    is_fallback=True,
                )
                for t in others
            ]

    return targets


async def stream_chat_completion(
    *,
    config_path: Path,
    environ: Mapping[str, str],
    messages: list[ChatInputMessage],
    requested_model: str,
    gateway_url: str | None = None,
    master_key: str = "",
    preferred_provider: str | None = None,
    preferred_key_index: int | None = None,
    temperature: float = 0.7,
    stats_logger: SmartCoreMetricsLogger | None = None,
) -> AsyncIterator[dict[str, Any]]:
    """Stream completion events across gateway or direct provider pool with fallback.

    Yields structured dicts:
      - {"type": "meta", "model_used": ..., "provider": ..., "key_label": ..., "is_fallback": ...}
      - {"type": "delta", "content": "..."}
      - {"type": "done", "content": "...", "model_used": ..., "provider": ..., "key_label": ..., "is_fallback": ..., "latency_ms": ..., "total_tokens": ...}
      - {"type": "error", "message": "..."}
    """
    import httpx

    config = read_config(config_path)
    targets = resolve_chat_targets(
        config,
        requested_model,
        environ,
        preferred_provider=preferred_provider,
        preferred_key_index=preferred_key_index,
    )

    # Route through local LiteLLM gateway when running and no manual slot/provider override is active
    use_gateway = bool(
        gateway_url
        and master_key
        and not preferred_provider
        and preferred_key_index is None
    )

    attempts: list[dict[str, Any]] = []
    if use_gateway:
        attempts.append(
            {
                "url": f"{gateway_url.rstrip('/')}/v1/chat/completions",
                "headers": {
                    "Authorization": f"Bearer {master_key}",
                    "Content-Type": "application/json",
                },
                "model": requested_model,
                "model_group": requested_model,
                "provider": "gateway",
                "key_label": "gateway",
                "is_fallback": False,
                "via_gateway": True,
            }
        )

    for target in targets:
        attempts.append(
            {
                "url": f"{target.api_base}/chat/completions",
                "headers": {
                    "Authorization": f"Bearer {target.api_key}",
                    "Content-Type": "application/json",
                },
                "model": target.upstream_model,
                "model_group": target.model_group,
                "provider": target.provider,
                "key_label": target.key_label,
                "is_fallback": target.is_fallback,
                "via_gateway": False,
            }
        )

    if not attempts:
        yield {
            "type": "error",
            "message": "No configured API keys found for this model. Add a key in Key Vault first.",
        }
        return

    logger = stats_logger or SmartCoreMetricsLogger()
    errors: list[str] = []

    async with httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=10.0)) as client:
        for idx, attempt in enumerate(attempts):
            started = datetime.now(timezone.utc)
            t0 = time.perf_counter()
            payload = {
                "model": attempt["model"],
                "messages": messages,
                "temperature": temperature,
                "stream": True,
            }
            full_text: list[str] = []
            total_tokens = 0
            actual_model = attempt["model"]
            sent_meta = False

            try:
                async with client.stream(
                    "POST",
                    attempt["url"],
                    headers=attempt["headers"],
                    json=payload,
                ) as response:
                    if response.status_code >= 400:
                        body = await response.aread()
                        snippet = body.decode("utf-8", errors="replace")[:180]
                        errors.append(
                            f"{attempt['key_label']} HTTP {response.status_code}: {snippet}"
                        )
                        if not attempt["via_gateway"]:
                            logger.log_failure_event(
                                {
                                    "model": f"{attempt['provider']}/{attempt['model']}",
                                    "litellm_params": {
                                        "litellm_metadata": {
                                            "model_group": attempt["model_group"],
                                            "original_model_group": requested_model,
                                            "attempted_fallbacks": idx,
                                        }
                                    },
                                    "exception": RuntimeError(f"HTTP {response.status_code}"),
                                },
                                None,
                                started,
                                datetime.now(timezone.utc),
                            )
                        continue

                    async for raw_line in response.aiter_lines():
                        line = raw_line.strip()
                        if not line or not line.startswith("data:"):
                            continue
                        data_str = line[5:].strip()
                        if data_str == "[DONE]":
                            break
                        try:
                            chunk = json.loads(data_str)
                        except json.JSONDecodeError:
                            continue

                        if isinstance(chunk.get("error"), dict):
                            err_msg = str(chunk["error"].get("message") or chunk["error"])
                            errors.append(f"{attempt['key_label']}: {err_msg}")
                            if full_text:
                                full_text.clear()
                                yield {"type": "replace", "content": ""}
                            break

                        if isinstance(chunk.get("model"), str) and chunk["model"]:
                            actual_model = chunk["model"]
                        usage = chunk.get("usage")
                        if isinstance(usage, dict):
                            total_tokens = int(usage.get("total_tokens") or total_tokens)

                        if not sent_meta:
                            sent_meta = True
                            yield {
                                "type": "meta",
                                "model_used": actual_model,
                                "provider": attempt["provider"],
                                "key_label": attempt["key_label"],
                                "is_fallback": attempt["is_fallback"],
                            }

                        choices = chunk.get("choices") or []
                        if choices and isinstance(choices[0], dict):
                            delta = choices[0].get("delta") or {}
                            piece = delta.get("content")
                            if isinstance(piece, str) and piece:
                                full_text.append(piece)
                                yield {"type": "delta", "content": piece}

                finished = datetime.now(timezone.utc)
                latency_ms = (time.perf_counter() - t0) * 1000.0
                content = "".join(full_text)
                if not content:
                    if not any(attempt["key_label"] in e for e in errors):
                        errors.append(f"{attempt['key_label']} returned empty stream.")
                    continue

                if not attempt["via_gateway"]:
                    logger.log_success_event(
                        {
                            "model": f"{attempt['provider']}/{actual_model}",
                            "litellm_params": {
                                "litellm_metadata": {
                                    "model_group": attempt["model_group"],
                                    "original_model_group": requested_model,
                                    "attempted_fallbacks": 1 if attempt["is_fallback"] else 0,
                                }
                            },
                        },
                        {"usage": {"total_tokens": total_tokens}, "model": actual_model},
                        started,
                        finished,
                    )

                yield {
                    "type": "done",
                    "content": content,
                    "model_used": actual_model,
                    "provider": attempt["provider"],
                    "key_label": attempt["key_label"],
                    "is_fallback": attempt["is_fallback"],
                    "latency_ms": round(latency_ms, 1),
                    "total_tokens": total_tokens,
                }
                return
            except Exception as exc:
                errors.append(f"{attempt['key_label']}: {type(exc).__name__}")
                if not attempt["via_gateway"]:
                    logger.log_failure_event(
                        {
                            "model": f"{attempt['provider']}/{attempt['model']}",
                            "litellm_params": {
                                "litellm_metadata": {
                                    "model_group": attempt["model_group"],
                                    "original_model_group": requested_model,
                                    "attempted_fallbacks": idx,
                                }
                            },
                            "exception": exc,
                        },
                        None,
                        started,
                        datetime.now(timezone.utc),
                    )
                continue

    yield {
        "type": "error",
        "message": "All configured providers failed: " + " | ".join(errors[:3]),
    }
