#!/usr/bin/env python3
"""Lightweight, zero-configuration local request telemetry for SmartCore."""

from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone
import os
from pathlib import Path
import sqlite3
import threading
from typing import Any

try:
    from litellm.integrations.custom_logger import CustomLogger
except ImportError:  # pragma: no cover - fallback when litellm is not installed
    class CustomLogger:  # type: ignore[no-redef]
        """Minimal stub so telemetry helpers remain importable without litellm."""


PROJECT_ROOT = Path(__file__).resolve().parent.parent


def get_stats_db_path() -> Path:
    """Resolve the local SQLite metrics database path."""
    override = os.environ.get("SMARTCORE_STATS_DB", "").strip()
    if override:
        return Path(override)
    data_dir = os.environ.get("SMARTCORE_DATA_DIR", "").strip()
    base = Path(data_dir) if data_dir else PROJECT_ROOT
    return base / ".smartcore" / "stats.db"


_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS request_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    model_group TEXT NOT NULL,
    provider_model TEXT NOT NULL,
    provider TEXT NOT NULL,
    status TEXT NOT NULL,
    is_fallback INTEGER NOT NULL DEFAULT 0,
    latency_ms REAL NOT NULL DEFAULT 0.0,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    error_type TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_request_events_timestamp
    ON request_events(timestamp);
CREATE INDEX IF NOT EXISTS idx_request_events_provider
    ON request_events(provider);
"""


def init_stats_db(db_path: Path | None = None) -> Path:
    """Create the local SQLite database and schema if missing."""
    path = db_path or get_stats_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=5.0)) as conn:
        with conn:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.executescript(_SCHEMA_SQL)
    return path


def _safe_int(value: Any) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _merged_metadata(data: dict[str, Any], litellm_params: dict[str, Any]) -> dict[str, Any]:
    merged: dict[str, Any] = {}
    for source in (
        data.get("metadata"),
        litellm_params.get("metadata"),
        data.get("litellm_metadata"),
        litellm_params.get("litellm_metadata"),
    ):
        if isinstance(source, dict):
            merged.update(source)
    return merged


def _extract_event_fields(
    kwargs: dict[str, Any] | None,
    response_obj: Any,
    start_time: Any,
    end_time: Any,
    *,
    status: str,
) -> dict[str, Any]:
    data = kwargs if isinstance(kwargs, dict) else {}
    litellm_params = data.get("litellm_params")
    if not isinstance(litellm_params, dict):
        litellm_params = {}
    metadata = _merged_metadata(data, litellm_params)

    provider_model = str(
        data.get("model")
        or litellm_params.get("model")
        or getattr(response_obj, "model", None)
        or "unknown"
    )
    current_model_group = str(
        metadata.get("model_group")
        or data.get("model_group")
        or provider_model
    )
    original_model_group = str(metadata.get("original_model_group") or "").strip()
    model_group = original_model_group or current_model_group
    provider = (
        str(data.get("custom_llm_provider") or "").strip()
        or (provider_model.split("/", 1)[0] if "/" in provider_model else "unknown")
    )

    attempted_fallbacks = _safe_int(metadata.get("attempted_fallbacks"))
    fallback_depth = _safe_int(data.get("fallback_depth"))
    is_fallback = int(
        bool(
            metadata.get("is_fallback")
            or data.get("is_fallback")
            or attempted_fallbacks > 0
            or fallback_depth > 0
            or (original_model_group and original_model_group != current_model_group)
        )
    )

    latency_ms = 0.0
    if start_time is not None and end_time is not None:
        try:
            latency_ms = max(0.0, (end_time - start_time).total_seconds() * 1000.0)
        except Exception:
            latency_ms = 0.0

    usage = getattr(response_obj, "usage", None)
    if usage is None and isinstance(response_obj, dict):
        usage = response_obj.get("usage")
    if isinstance(usage, dict):
        prompt_tokens = _safe_int(usage.get("prompt_tokens"))
        completion_tokens = _safe_int(usage.get("completion_tokens"))
        total_tokens = _safe_int(usage.get("total_tokens"))
    else:
        prompt_tokens = _safe_int(getattr(usage, "prompt_tokens", 0))
        completion_tokens = _safe_int(getattr(usage, "completion_tokens", 0))
        total_tokens = _safe_int(getattr(usage, "total_tokens", 0))

    if total_tokens == 0 and (prompt_tokens or completion_tokens):
        total_tokens = prompt_tokens + completion_tokens

    error_type = ""
    if status == "failure":
        exc = data.get("exception")
        if exc is not None:
            error_type = type(exc).__name__
        elif response_obj is not None and not isinstance(response_obj, dict):
            error_type = type(response_obj).__name__
        else:
            error_type = "ProxyError"

    return {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "model_group": model_group,
        "provider_model": provider_model,
        "provider": provider,
        "status": status,
        "is_fallback": is_fallback,
        "latency_ms": round(latency_ms, 2),
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "total_tokens": total_tokens,
        "error_type": error_type,
    }


class SmartCoreMetricsLogger(CustomLogger):
    """Privacy-preserving LiteLLM callback storing aggregate request telemetry."""

    def __init__(self, db_path: Path | None = None) -> None:
        super().__init__()
        self._db_path = db_path
        self._lock = threading.Lock()

    def _record(self, event: dict[str, Any]) -> None:
        try:
            with self._lock:
                db_path = init_stats_db(self._db_path)
                with closing(sqlite3.connect(db_path, timeout=5.0)) as conn:
                    with conn:
                        conn.execute(
                            """
                            INSERT INTO request_events (
                                timestamp, model_group, provider_model, provider,
                                status, is_fallback, latency_ms,
                                prompt_tokens, completion_tokens, total_tokens, error_type
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                event["timestamp"],
                                event["model_group"],
                                event["provider_model"],
                                event["provider"],
                                event["status"],
                                event["is_fallback"],
                                event["latency_ms"],
                                event["prompt_tokens"],
                                event["completion_tokens"],
                                event["total_tokens"],
                                event["error_type"],
                            ),
                        )
        except Exception:
            # Never break proxy requests if local stats storage fails.
            return

    def log_success_event(self, kwargs, response_obj, start_time, end_time):  # type: ignore[override]
        self._record(
            _extract_event_fields(
                kwargs, response_obj, start_time, end_time, status="success"
            )
        )

    def log_failure_event(self, kwargs, response_obj, start_time, end_time):  # type: ignore[override]
        self._record(
            _extract_event_fields(
                kwargs, response_obj, start_time, end_time, status="failure"
            )
        )

    async def async_log_success_event(self, kwargs, response_obj, start_time, end_time):  # type: ignore[override]
        self.log_success_event(kwargs, response_obj, start_time, end_time)

    async def async_log_failure_event(self, kwargs, response_obj, start_time, end_time):  # type: ignore[override]
        self.log_failure_event(kwargs, response_obj, start_time, end_time)


smartcore_metrics = SmartCoreMetricsLogger()
