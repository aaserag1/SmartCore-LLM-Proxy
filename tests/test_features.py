from __future__ import annotations

from datetime import datetime, timedelta, timezone
from io import StringIO
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import doctor  # noqa: E402
from metrics_callback import SmartCoreMetricsLogger  # noqa: E402
import start_proxy  # noqa: E402
from stats import format_stats_report, reset_stats, summarize_stats  # noqa: E402


class _FakeUsage:
    def __init__(self, prompt_tokens: int, completion_tokens: int) -> None:
        self.prompt_tokens = prompt_tokens
        self.completion_tokens = completion_tokens
        self.total_tokens = prompt_tokens + completion_tokens


class _FakeResponse:
    def __init__(self, model: str, prompt_tokens: int, completion_tokens: int) -> None:
        self.model = model
        self.usage = _FakeUsage(prompt_tokens, completion_tokens)


class StatsAndMetricsTests(unittest.TestCase):
    def test_metrics_callback_records_and_summarizes_events(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            db_path = Path(directory) / "stats.db"
            logger = SmartCoreMetricsLogger(db_path=db_path)

            t0 = datetime.now(timezone.utc)
            t1 = t0 + timedelta(milliseconds=150)
            logger.log_success_event(
                {
                    "model": "gemini/gemini-2.5-flash",
                    "litellm_params": {"metadata": {"model_group": "smart-core"}},
                },
                _FakeResponse("gemini/gemini-2.5-flash", 100, 50),
                t0,
                t1,
            )
            logger.log_failure_event(
                {
                    "model": "gemini/gemini-2.5-flash",
                    "litellm_params": {"metadata": {"model_group": "smart-core"}},
                    "exception": TimeoutError("upstream timeout"),
                },
                None,
                t0,
                t1,
            )
            logger.log_success_event(
                {
                    "model": "deepseek/deepseek-chat",
                    "fallback_depth": 1,
                    "litellm_params": {
                        "litellm_metadata": {
                            "model_group": "deepseek-chat",
                            "original_model_group": "smart-core",
                            "attempted_fallbacks": 1,
                        }
                    },
                },
                _FakeResponse("deepseek/deepseek-chat", 80, 40),
                t0,
                t1,
            )

            report = summarize_stats(db_path)
            self.assertTrue(report["exists"])
            self.assertEqual(report["total_requests"], 3)
            self.assertEqual(report["successful_requests"], 2)
            self.assertEqual(report["failed_requests"], 1)
            self.assertEqual(report["fallback_requests"], 1)
            self.assertEqual(report["total_tokens"], 270)
            self.assertIn("Total requests: 3", format_stats_report(report))

            reset_stats(db_path)
            cleared = summarize_stats(db_path)
            self.assertEqual(cleared["total_requests"], 0)


class DoctorAndCliTests(unittest.TestCase):
    def test_doctor_offline_with_partial_provider_succeeds_when_healthy(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            dir_path = Path(directory)
            env_path = dir_path / ".env"
            env_path.write_text(
                "GEMINI_API_KEY=AIza-fake-test-key\n"
                f"LITELLM_MASTER_KEY=sk-{'x' * 32}\n",
                encoding="utf-8",
            )
            with patch.dict(os.environ, {}, clear=True):
                report = doctor.run_diagnostics(
                    config_path=ROOT / "config.yaml",
                    env_path=env_path,
                    offline=True,
                    allow_partial_providers=True,
                    project_root=ROOT,
                )
            checks = {item["name"]: item for item in report["checks"]}
            self.assertEqual(checks["secret:GEMINI_API_KEY"]["status"], "ok")
            self.assertEqual(checks["secret:DEEPSEEK_API_KEY"]["status"], "warn")
            self.assertEqual(checks["config"]["status"], "ok")
            formatted = doctor.format_diagnostics(report)
            self.assertNotIn("AIza-fake-test-key", formatted)
            self.assertNotIn("x" * 32, formatted)

    def test_start_proxy_init_and_stats_cli_flags(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            dir_path = Path(directory)
            env_path = dir_path / ".env"
            config_path = dir_path / "config.yaml"
            db_path = dir_path / "stats.db"

            stdout = StringIO()
            with patch("sys.stdout", stdout):
                code = start_proxy.main(
                    [
                        "--init",
                        "--env-file",
                        str(env_path),
                        "--config",
                        str(config_path),
                        "--preset",
                        "coding",
                    ]
                )
            self.assertEqual(code, 0)
            self.assertTrue(env_path.is_file())
            self.assertTrue(config_path.is_file())
            self.assertIn("smart-fast", config_path.read_text(encoding="utf-8"))

            with patch.dict(os.environ, {"SMARTCORE_STATS_DB": str(db_path)}):
                out_stats = StringIO()
                with patch("sys.stdout", out_stats):
                    stats_code = start_proxy.main(["--stats"])
                self.assertEqual(stats_code, 0)
                self.assertIn("No requests recorded yet", out_stats.getvalue())

    def test_doctor_json_flag_outputs_valid_json(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            env_path = Path(directory) / ".env"
            env_path.write_text(
                f"GEMINI_API_KEY=g1\nDEEPSEEK_API_KEY=d1\nLITELLM_MASTER_KEY=sk-{'z' * 32}\n",
                encoding="utf-8",
            )
            stdout = StringIO()
            with patch.dict(os.environ, {}, clear=True):
                with patch("sys.stdout", stdout):
                    doctor.main(
                        [
                            "--config",
                            str(ROOT / "config.yaml"),
                            "--env-file",
                            str(env_path),
                            "--offline",
                            "--json",
                        ]
                    )
            parsed = json.loads(stdout.getvalue())
            self.assertIn("checks", parsed)
            self.assertIn("healthy", parsed)


if __name__ == "__main__":
    unittest.main()
