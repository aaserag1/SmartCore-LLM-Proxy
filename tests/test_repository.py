from __future__ import annotations

from pathlib import Path
import sys
import unittest

import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from check_config import check_version_sync  # noqa: E402
from presets import get_preset_config  # noqa: E402


class RepositoryTests(unittest.TestCase):
    def test_expected_community_files_exist(self) -> None:
        expected = [
            "README.md",
            "READMEar.md",
            "LICENSE",
            "CONTRIBUTING.md",
            "CODE_OF_CONDUCT.md",
            "SECURITY.md",
            "scripts/check_config.py",
            "scripts/start_proxy.py",
            "scripts/doctor.py",
            "scripts/presets.py",
            "scripts/stats.py",
            "scripts/metrics_callback.py",
            "scripts/chat_engine.py",
            "scripts/browser_agent.py",
            "scripts/media_studio.py",
            "scripts/web_bridge.py",
            "scripts/workspace_agent.py",
            "scripts/studio_api.py",
            "extension/manifest.json",
            "extension/background.js",
            "extension/bridge_content.js",
            "extension/sidepanel.html",
            "extension/sidepanel.js",
            "app/package.json",
            "desktop/package.json",
            "desktop/main.js",
            "desktop/preload.js",
            "desktop/build-win.ps1",
            ".github/pull_request_template.md",
            ".github/ISSUE_TEMPLATE/bug_report.yml",
            ".github/ISSUE_TEMPLATE/feature_request.yml",
        ]
        for relative_path in expected:
            with self.subTest(path=relative_path):
                self.assertTrue((ROOT / relative_path).is_file())

    def test_readme_links_do_not_contain_search_placeholders(self) -> None:
        for filename in ("README.md", "READMEar.md"):
            content = (ROOT / filename).read_text(encoding="utf-8")
            with self.subTest(file=filename):
                self.assertNotIn("google.com/search?q=", content)
                self.assertNotIn("[](https://", content)

    def test_env_and_runtime_files_are_ignored_but_example_is_tracked(self) -> None:
        ignore_rules = (ROOT / ".gitignore").read_text(encoding="utf-8").splitlines()
        self.assertIn(".env", ignore_rules)
        self.assertIn("!.env.example", ignore_rules)
        self.assertIn(".smartcore/", ignore_rules)

    def test_all_yaml_files_parse(self) -> None:
        yaml_files = [
            path
            for path in (list(ROOT.rglob("*.yml")) + list(ROOT.rglob("*.yaml")))
            if ".git" not in path.parts
            and ".venv" not in path.parts
            and ".smartcore" not in path.parts
            and "node_modules" not in path.parts
        ]
        self.assertTrue(yaml_files)
        for path in yaml_files:
            with self.subTest(path=path.relative_to(ROOT)):
                with path.open(encoding="utf-8") as stream:
                    yaml.safe_load(stream)

    def test_compose_binds_gateway_to_localhost(self) -> None:
        compose = yaml.safe_load(
            (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
        )
        ports = compose["services"]["smartcore"]["ports"]
        self.assertTrue(all(str(port).startswith("127.0.0.1:") for port in ports))

    def test_litellm_versions_are_synchronized(self) -> None:
        self.assertEqual(check_version_sync(ROOT), [])

    def test_default_config_matches_default_preset(self) -> None:
        config = yaml.safe_load((ROOT / "config.yaml").read_text(encoding="utf-8"))
        self.assertEqual(config, get_preset_config("default"))


if __name__ == "__main__":
    unittest.main()
