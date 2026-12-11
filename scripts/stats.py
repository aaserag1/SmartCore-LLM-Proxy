#!/usr/bin/env python3
"""Inspect or reset local SmartCore gateway usage and fallback metrics."""

from __future__ import annotations

import argparse
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
import sys
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from metrics_callback import get_stats_db_path, init_stats_db  # noqa: E402


def summarize_stats(
    db_path: Path | None = None, *, since_hours: int | None = None
) -> dict[str, Any]:
    """Aggregate request counts, fallbacks, latency, and tokens from SQLite."""
    target = db_path or get_stats_db_path()
    if not target.exists():
        return {
            "database": str(target),
            "exists": False,
            "total_requests": 0,
            "successful_requests": 0,
            "failed_requests": 0,
            "fallback_requests": 0,
            "avg_latency_ms": 0.0,
            "total_tokens": 0,
            "by_provider": [],
            "by_model_group": [],
            "timeline": [],
            "recent_issues": [],
        }

    init_stats_db(target)
    now = datetime.now(timezone.utc)
    where_clause = ""
    params: tuple[Any, ...] = ()
    if since_hours is not None and since_hours > 0:
        cutoff = (now - timedelta(hours=since_hours)).isoformat()
        where_clause = "WHERE timestamp >= ?"
        params = (cutoff,)

    with closing(sqlite3.connect(target, timeout=5.0)) as conn:
        conn.row_factory = sqlite3.Row
        summary_row = conn.execute(
            f"""
            SELECT
                COUNT(*) AS total_requests,
                COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS successful_requests,
                COALESCE(SUM(CASE WHEN status = 'failure' THEN 1 ELSE 0 END), 0) AS failed_requests,
                COALESCE(SUM(CASE WHEN is_fallback = 1 THEN 1 ELSE 0 END), 0) AS fallback_requests,
                COALESCE(AVG(latency_ms), 0.0) AS avg_latency_ms,
                COALESCE(SUM(total_tokens), 0) AS total_tokens
            FROM request_events
            {where_clause}
            """,
            params,
        ).fetchone()

        provider_rows = conn.execute(
            f"""
            SELECT
                provider,
                COUNT(*) AS requests,
                COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS successes,
                COALESCE(SUM(CASE WHEN status = 'failure' THEN 1 ELSE 0 END), 0) AS failures,
                COALESCE(AVG(latency_ms), 0.0) AS avg_latency_ms,
                COALESCE(SUM(total_tokens), 0) AS total_tokens
            FROM request_events
            {where_clause}
            GROUP BY provider
            ORDER BY requests DESC, provider ASC
            """,
            params,
        ).fetchall()

        model_rows = conn.execute(
            f"""
            SELECT
                model_group,
                COUNT(*) AS requests,
                COALESCE(SUM(CASE WHEN is_fallback = 1 THEN 1 ELSE 0 END), 0) AS fallbacks,
                COALESCE(SUM(total_tokens), 0) AS total_tokens
            FROM request_events
            {where_clause}
            GROUP BY model_group
            ORDER BY requests DESC, model_group ASC
            """,
            params,
        ).fetchall()

        # The rolling window is independent of since_hours and spans 25 UTC
        # clock hours when it includes partial hours at both ends.
        timeline_hours = 24
        timeline_cutoff = now - timedelta(hours=timeline_hours)
        timeline_rows = conn.execute(
            """
            SELECT
                substr(timestamp, 1, 13) AS hour,
                COUNT(*) AS requests,
                COALESCE(SUM(CASE WHEN status = 'failure' THEN 1 ELSE 0 END), 0) AS failures,
                COALESCE(SUM(CASE WHEN status = 'success' AND is_fallback = 1 THEN 1 ELSE 0 END), 0) AS fallbacks,
                COALESCE(AVG(latency_ms), 0.0) AS avg_latency_ms
            FROM request_events
            WHERE timestamp BETWEEN ? AND ?
            GROUP BY hour
            """,
            (timeline_cutoff.isoformat(), now.isoformat()),
        ).fetchall()

        recent_issue_rows = conn.execute(
            """
            SELECT timestamp, model_group, provider, status, is_fallback, error_type, latency_ms
            FROM request_events
            WHERE status = 'failure' OR is_fallback = 1
            ORDER BY timestamp DESC
            LIMIT 8
            """
        ).fetchall()

    by_hour = {row["hour"]: row for row in timeline_rows}
    timeline = []
    first_hour = timeline_cutoff.replace(minute=0, second=0, microsecond=0)
    for i in range(timeline_hours + 1):
        bucket = first_hour + timedelta(hours=i)
        row = by_hour.get(bucket.strftime("%Y-%m-%dT%H"))
        timeline.append(
            {
                "hour": bucket.isoformat(),
                "requests": int(row["requests"]) if row else 0,
                "failures": int(row["failures"]) if row else 0,
                "fallbacks": int(row["fallbacks"]) if row else 0,
                "avg_latency_ms": round(float(row["avg_latency_ms"]), 1) if row else 0.0,
            }
        )

    return {
        "database": str(target),
        "exists": True,
        "total_requests": int(summary_row["total_requests"]),
        "successful_requests": int(summary_row["successful_requests"]),
        "failed_requests": int(summary_row["failed_requests"]),
        "fallback_requests": int(summary_row["fallback_requests"]),
        "avg_latency_ms": round(float(summary_row["avg_latency_ms"]), 1),
        "total_tokens": int(summary_row["total_tokens"]),
        "by_provider": [
            {
                "provider": row["provider"],
                "requests": int(row["requests"]),
                "successes": int(row["successes"]),
                "failures": int(row["failures"]),
                "avg_latency_ms": round(float(row["avg_latency_ms"]), 1),
                "total_tokens": int(row["total_tokens"]),
            }
            for row in provider_rows
        ],
        "by_model_group": [
            {
                "model_group": row["model_group"],
                "requests": int(row["requests"]),
                "fallbacks": int(row["fallbacks"]),
                "total_tokens": int(row["total_tokens"]),
            }
            for row in model_rows
        ],
        "timeline": timeline,
        "recent_issues": [
            {
                "timestamp": row["timestamp"],
                "model_group": row["model_group"],
                "provider": row["provider"],
                "status": row["status"],
                "is_fallback": bool(row["is_fallback"]),
                "error_type": row["error_type"],
                "latency_ms": round(float(row["latency_ms"]), 1),
            }
            for row in recent_issue_rows
        ],
    }


def reset_stats(db_path: Path | None = None) -> Path:
    """Clear all recorded request events from the local stats database."""
    target = init_stats_db(db_path)
    with closing(sqlite3.connect(target, timeout=5.0)) as conn:
        with conn:
            conn.execute("DELETE FROM request_events")
    return target


def format_stats_report(report: dict[str, Any]) -> str:
    """Format aggregated gateway telemetry as a readable terminal report."""
    lines = [
        "SmartCore Gateway Usage Stats",
        f"Database: {report['database']}",
    ]
    if not report["exists"] or report["total_requests"] == 0:
        lines.append("No requests recorded yet. Start the proxy and send a request first.")
        return "\n".join(lines)

    total = report["total_requests"]
    fallback_pct = (report["fallback_requests"] / total * 100.0) if total else 0.0
    lines.extend(
        [
            f"Total requests: {total} "
            f"(success: {report['successful_requests']}, "
            f"failed: {report['failed_requests']}, "
            f"fallbacks: {report['fallback_requests']} / {fallback_pct:.1f}%)",
            f"Average latency: {report['avg_latency_ms']} ms | Total tokens: {report['total_tokens']}",
        ]
    )

    if report["by_provider"]:
        lines.append("\nBy Provider:")
        for item in report["by_provider"]:
            lines.append(
                f"  - {item['provider']}: {item['requests']} reqs "
                f"({item['successes']} ok, {item['failures']} err, "
                f"{item['avg_latency_ms']} ms avg, {item['total_tokens']} tokens)"
            )

    if report["by_model_group"]:
        lines.append("\nBy Model Group:")
        for item in report["by_model_group"]:
            lines.append(
                f"  - {item['model_group']}: {item['requests']} reqs "
                f"({item['fallbacks']} fallback, {item['total_tokens']} tokens)"
            )

    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--hours",
        type=int,
        help="Show metrics only from the last N hours.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Output metrics as JSON.",
    )
    parser.add_argument(
        "--reset",
        action="store_true",
        help="Reset recorded usage statistics.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.reset:
        target = reset_stats()
        print(f"[OK] Reset SmartCore stats in {target}")
        return 0

    report = summarize_stats(since_hours=args.hours)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(format_stats_report(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
