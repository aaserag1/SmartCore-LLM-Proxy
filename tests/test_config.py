from __future__ import annotations

import importlib.util
import os
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from check_config import (  # noqa: E402
    build_runtime_config,
    check_version_sync,
    ensure_env_file,
    find_litellm_executable,
    load_env_file,
    parse_env_file,
    read_config,
    resolve_listener_address,
    resolve_provider_keys,
    validate_config,
)
from presets import get_preset_config, get_preset_names  # noqa: E402


class ConfigValidationTests(unittest.TestCase):
    def test_repository_config_is_valid(self) -> None:
        config = read_config(ROOT / "config.yaml")
        errors, references = validate_config(config)

        self.assertEqual(errors, [])
        self.assertEqual(
            references,
            {"GEMINI_API_KEY", "DEEPSEEK_API_KEY", "LITELLM_MASTER_KEY"},
        )

    def test_all_presets_validate_cleanly(self) -> None:
        for preset_name in get_preset_names():
            with self.subTest(preset=preset_name):
                config = get_preset_config(preset_name)
                errors, _ = validate_config(config)
                self.assertEqual(errors, [])

    def test_inline_credentials_are_rejected(self) -> None:
        config = read_config(ROOT / "config.yaml")
        config["model_list"][0]["litellm_params"]["api_key"] = "real-secret"

        errors, _ = validate_config(config)

        self.assertTrue(any("do not store credentials" in error for error in errors))

    def test_unknown_fallback_and_context_fallback_are_rejected(self) -> None:
        for field in ("fallbacks", "context_window_fallbacks"):
            with self.subTest(field=field):
                config = read_config(ROOT / "config.yaml")
                config["router_settings"][field] = [
                    {"smart-core": ["missing-model"]}
                ]

                errors, _ = validate_config(config)

                self.assertTrue(
                    any("unknown fallback model" in error for error in errors)
                )

    def test_environment_check_reports_empty_values(self) -> None:
        config = read_config(ROOT / "config.yaml")
        clean_environment = {
            key: value
            for key, value in os.environ.items()
            if key
            not in {
                "GEMINI_API_KEY",
                "GEMINI_API_KEYS",
                "DEEPSEEK_API_KEY",
                "DEEPSEEK_API_KEYS",
                "LITELLM_MASTER_KEY",
            }
        }

        with patch.dict(os.environ, clean_environment, clear=True):
            errors, _ = validate_config(config, check_environment=True)

        self.assertEqual(
            sum("missing or empty" in error for error in errors),
            3,
        )

    def test_partial_provider_mode_accepts_single_provider(self) -> None:
        config = read_config(ROOT / "config.yaml")
        env = {
            "GEMINI_API_KEY": "AIza-only-gemini",
            "LITELLM_MASTER_KEY": "sk-" + "a" * 32,
        }
        errors, _ = validate_config(
            config,
            check_environment=True,
            allow_partial_providers=True,
            environ=env,
        )
        self.assertEqual(errors, [])

        runtime, extra_env, meta = build_runtime_config(
            config,
            environ=env,
            allow_partial_providers=True,
            enable_stats=False,
        )
        self.assertEqual(extra_env, {})
        self.assertEqual(meta["active_models"], ["smart-core", "smart-reasoning"])
        self.assertEqual(
            meta["skipped_deployments"], ["deepseek-chat", "deepseek-reasoner"]
        )
        self.assertEqual(runtime["router_settings"]["fallbacks"], [])
        self.assertEqual(runtime["router_settings"]["context_window_fallbacks"], [])

    def test_partial_provider_mode_rejects_zero_providers(self) -> None:
        config = read_config(ROOT / "config.yaml")
        env = {"LITELLM_MASTER_KEY": "sk-" + "a" * 32}
        errors, _ = validate_config(
            config,
            check_environment=True,
            allow_partial_providers=True,
            environ=env,
        )
        self.assertTrue(
            any("No provider deployments" in error for error in errors)
        )

    def test_multi_key_pool_resolution_and_runtime_expansion(self) -> None:
        env = {
            "GEMINI_API_KEY": "g-key-1",
            "GEMINI_API_KEYS": "g-key-2, g-key-3, g-key-1",
            "GEMINI_API_KEY_4": "g-key-4",
            "DEEPSEEK_API_KEY": "ds-key-1",
            "LITELLM_MASTER_KEY": "sk-" + "m" * 32,
        }
        self.assertEqual(
            resolve_provider_keys("GEMINI_API_KEY", env),
            ["g-key-1", "g-key-2", "g-key-3", "g-key-4"],
        )

        config = read_config(ROOT / "config.yaml")
        runtime, extra_env, meta = build_runtime_config(
            config, environ=env, enable_stats=True
        )
        self.assertEqual(meta["key_counts"]["GEMINI_API_KEY"], 4)
        self.assertEqual(meta["key_counts"]["DEEPSEEK_API_KEY"], 1)
        # 4 keys for smart-core + 1 deepseek-chat + 4 keys for smart-reasoning + 1 deepseek-reasoner = 10
        self.assertEqual(len(runtime["model_list"]), 10)
        # Ensure raw keys are never written to runtime YAML, only os.environ/... references
        for deployment in runtime["model_list"]:
            api_key_value = deployment["litellm_params"]["api_key"]
            self.assertTrue(api_key_value.startswith("os.environ/"))
            self.assertNotIn("g-key-", api_key_value)
        self.assertEqual(extra_env["SMARTCORE_POOL_GEMINI_API_KEY_1"], "g-key-1")
        self.assertEqual(extra_env["SMARTCORE_POOL_GEMINI_API_KEY_4"], "g-key-4")
        self.assertIn(
            "scripts.metrics_callback.smartcore_metrics",
            runtime["litellm_settings"]["callbacks"],
        )

    def test_ensure_env_file_creates_and_preserves_secrets(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            dir_path = Path(directory)
            env_path = dir_path / ".env"

            first = ensure_env_file(env_path, ROOT / ".env.example")
            self.assertTrue(first["created"])
            self.assertTrue(first["generated_master_key"])
            master_key = first["values"]["LITELLM_MASTER_KEY"]
            self.assertTrue(master_key.startswith("sk-"))
            self.assertGreaterEqual(len(master_key), 24)

            # Add user provider key and re-run --init without --force
            env_path.write_text(
                env_path.read_text(encoding="utf-8").replace(
                    "GEMINI_API_KEY=", "GEMINI_API_KEY=user-gemini-key"
                ),
                encoding="utf-8",
            )
            second = ensure_env_file(env_path, ROOT / ".env.example", force=False)
            self.assertFalse(second["created"])
            self.assertFalse(second["generated_master_key"])
            self.assertEqual(second["values"]["LITELLM_MASTER_KEY"], master_key)
            self.assertEqual(second["values"]["GEMINI_API_KEY"], "user-gemini-key")

    def test_resolve_listener_address_handles_empty_port_and_bounds(self) -> None:
        self.assertEqual(
            resolve_listener_address(None, None, {"HOST": "", "PORT": ""}),
            ("127.0.0.1", 4000),
        )
        with self.assertRaises(ValueError):
            resolve_listener_address(None, 0, {})
        with self.assertRaises(ValueError):
            resolve_listener_address(None, None, {"PORT": "abc"})

    def test_check_version_sync_detects_mismatch(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "requirements.txt").write_text(
                "litellm[proxy]==1.106.2\n", encoding="utf-8"
            )
            (root / "docker-compose.yml").write_text(
                "services:\n  smartcore:\n    image: ghcr.io/berriai/litellm:v1.93.0\n",
                encoding="utf-8",
            )
            errors = check_version_sync(root)
            self.assertEqual(len(errors), 1)
            self.assertIn("mismatch", errors[0])

    def test_parse_env_file_returns_empty_mapping_for_missing_or_comment_only_files(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as directory:
            directory_path = Path(directory)
            self.assertEqual(parse_env_file(directory_path / "missing.env"), {})

            env_path = directory_path / ".env"
            env_path.write_text("\n # comment\n\t# another comment\n", encoding="utf-8")
            self.assertEqual(parse_env_file(env_path), {})

    def test_parse_env_file_rejects_missing_equals_and_invalid_names(self) -> None:
        cases = [
            ("NO_VALUE\n", "expected KEY=VALUE"),
            ("1INVALID=value\n", "invalid variable name '1INVALID'"),
            ("export =value\n", "invalid variable name ''"),
        ]
        with tempfile.TemporaryDirectory() as directory:
            env_path = Path(directory) / ".env"
            escaped_path = re.escape(str(env_path))
            for content, message in cases:
                with self.subTest(content=content):
                    env_path.write_text(content, encoding="utf-8")
                    with self.assertRaisesRegex(
                        ValueError, rf"{escaped_path}:1: {re.escape(message)}"
                    ):
                        parse_env_file(env_path)

    def test_env_loader_supports_export_quotes_and_preserves_process_values(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            env_path = Path(directory) / ".env"
            env_path.write_text(
                "export FIRST=\"one\"\nSECOND='two'\nEXISTING=file\n",
                encoding="utf-8",
            )
            with patch.dict(os.environ, {"EXISTING": "process"}, clear=True):
                values = load_env_file(env_path)
                self.assertEqual(values["FIRST"], "one")
                self.assertEqual(os.environ["FIRST"], "one")
                self.assertEqual(os.environ["SECOND"], "two")
                self.assertEqual(os.environ["EXISTING"], "process")

    def test_litellm_console_script_is_discoverable_when_installed(self) -> None:
        if importlib.util.find_spec("litellm") is None:
            self.skipTest("LiteLLM is not installed in the validation-only environment")

        executable = find_litellm_executable()

        self.assertIsNotNone(executable)
        self.assertTrue(Path(executable).is_file())


if __name__ == "__main__":
    unittest.main()
