from __future__ import annotations

import importlib.util
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from chat_engine import ChatStore, resolve_chat_targets  # noqa: E402
from check_config import read_config  # noqa: E402
import studio_api  # noqa: E402


class ChatEngineUnitTests(unittest.TestCase):
    def test_chat_store_crud_and_message_metadata(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = ChatStore(Path(tmp) / "chat.db")
            created = store.create_conversation(title="Test Session", model="smart-core")
            self.assertEqual(created["title"], "Test Session")

            store.add_message(created["id"], role="user", content="Hello")
            store.add_message(
                created["id"],
                role="assistant",
                content="Hi!",
                model_requested="smart-core",
                model_used="deepseek-chat",
                provider="deepseek",
                key_label="deepseek#1",
                is_fallback=True,
                latency_ms=120.5,
                total_tokens=42,
            )

            listed = store.list_conversations()
            self.assertEqual(len(listed), 1)
            self.assertEqual(listed[0]["message_count"], 2)

            detail = store.get_conversation(created["id"])
            self.assertIsNotNone(detail)
            assert detail is not None
            self.assertEqual(len(detail["messages"]), 2)
            self.assertEqual(detail["messages"][1]["is_fallback"], 1)
            self.assertEqual(detail["messages"][1]["provider"], "deepseek")

            self.assertTrue(store.delete_conversation(created["id"]))
            self.assertIsNone(store.get_conversation(created["id"]))

    def test_resolve_chat_targets_respects_fallback_and_key_override(self) -> None:
        config = read_config(ROOT / "config.yaml")
        env = {
            "GEMINI_API_KEY": "g1",
            "GEMINI_API_KEYS": "g2,g3",
            "DEEPSEEK_API_KEY": "ds1",
        }
        targets = resolve_chat_targets(
            config,
            "smart-core",
            env,
            preferred_key_index=2,
        )
        self.assertEqual(
            [t.key_label for t in targets],
            ["gemini#2", "gemini#1", "gemini#3", "deepseek#1"],
        )
        self.assertFalse(targets[0].is_fallback)
        self.assertTrue(targets[-1].is_fallback)

        override_provider = resolve_chat_targets(
            config,
            "smart-core",
            env,
            preferred_provider="deepseek",
        )
        self.assertEqual(override_provider[0].provider, "deepseek")
        self.assertFalse(override_provider[0].is_fallback)


class StudioSettingsPersistenceTests(unittest.TestCase):
    def test_corrupt_settings_are_reported_and_saves_are_atomic(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            settings_path = Path(tmp) / "settings.json"
            settings_path.write_text("{not-json", encoding="utf-8")
            with self.assertLogs("studio_runtime", level="WARNING") as captured:
                loaded = studio_api._load_studio_settings(settings_path)
                saved = studio_api._save_studio_settings(settings_path, {"language": "en"})
            self.assertEqual(len(captured.records), 2)
            self.assertEqual(loaded["language"], "ar")

            self.assertEqual(saved["language"], "en")
            self.assertEqual(json.loads(settings_path.read_text(encoding="utf-8"))["language"], "en")
            self.assertEqual(list(Path(tmp).glob(".settings.json.*.tmp")), [])


class StudioApiTests(unittest.TestCase):
    def setUp(self) -> None:
        if importlib.util.find_spec("fastapi") is None:
            self.skipTest("FastAPI is not installed in the validation-only environment")

    def test_studio_api_endpoints_and_live_mock_chat(self) -> None:
        from fastapi.testclient import TestClient

        class MockUpstream(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:
                return

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                _ = self.rfile.read(length)
                if self.path.startswith("/primary"):
                    self.send_response(429)
                    self.end_headers()
                    self.wfile.write(b'{"error":"rate_limit"}')
                    return
                body = (
                    'data: {"id":"1","model":"mock-fallback","choices":[{"delta":{"content":"Hello "}}]}\n\n'
                    'data: {"id":"1","model":"mock-fallback","choices":[{"delta":{"content":"SmartCore"}}],"usage":{"total_tokens":19}}\n\n'
                    "data: [DONE]\n\n"
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = ThreadingHTTPServer(("127.0.0.1", 0), MockUpstream)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                cfg = root / "config.yaml"
                env_file = root / ".env"
                (root / ".env.example").write_text(
                    (ROOT / ".env.example").read_text(encoding="utf-8"),
                    encoding="utf-8",
                )
                cfg.write_text(
                    f"""model_list:
  - model_name: smart-core
    litellm_params:
      model: openai/mock-primary
      api_base: http://127.0.0.1:{port}/primary
      api_key: os.environ/GEMINI_API_KEY
  - model_name: deepseek-chat
    litellm_params:
      model: openai/mock-fallback
      api_base: http://127.0.0.1:{port}/fallback
      api_key: os.environ/DEEPSEEK_API_KEY
router_settings:
  fallbacks:
    - smart-core:
        - deepseek-chat
general_settings:
  master_key: os.environ/LITELLM_MASTER_KEY
""",
                    encoding="utf-8",
                )

                with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                    s.bind(("127.0.0.1", 0))
                    unused_gw_port = int(s.getsockname()[1])
                settings_file = root / ".smartcore" / "settings.json"
                settings_file.parent.mkdir(parents=True, exist_ok=True)
                settings_file.write_text(json.dumps({"port": unused_gw_port}), encoding="utf-8")

                clean_env: dict[str, str] = {}
                with patch.dict("os.environ", clean_env, clear=True):
                    app = studio_api.create_app(
                        project_root=root,
                        config_path=cfg,
                        env_path=env_file,
                        chat_db_path=root / ".smartcore" / "chat.db",
                        stats_db_path=root / ".smartcore" / "stats.db",
                        settings_path=settings_file,
                        dist_dir=root / "missing-dist",
                    )
                    with TestClient(app, client=("127.0.0.1", 12345), base_url="http://127.0.0.1") as client:
                        unauthenticated = client.get("/api/keys")
                        self.assertEqual(unauthenticated.status_code, 401)
                        unauthenticated_download = client.get("/api/bridge/extension.zip")
                        self.assertEqual(unauthenticated_download.status_code, 401)
                        session = client.get("/api/session")
                        self.assertEqual(session.status_code, 200)
                        self.assertIn("httponly", session.headers.get("set-cookie", "").lower())
                        self.assertIn("samesite=strict", session.headers.get("set-cookie", "").lower())
                        extension_session = client.get(
                            "/api/session",
                            headers={"Origin": "chrome-extension://abcdefabcdefabcdefabcdefabcdefab"},
                        )
                        self.assertEqual(extension_session.status_code, 403)
                        foreign_local_session = client.get(
                            "/api/session",
                            headers={"Origin": "http://localhost:3000"},
                        )
                        self.assertEqual(foreign_local_session.status_code, 403)
                        client.headers.update({"X-SmartCore-Studio-Token": session.json()["token"]})
                        # The HttpOnly cookie also authorizes media requests from the UI.
                        client.headers.pop("X-SmartCore-Studio-Token")
                        media_missing = client.get("/api/media/files/images/missing.png")
                        self.assertEqual(media_missing.status_code, 404)
                        client.headers.update({"X-SmartCore-Studio-Token": session.json()["token"]})
                        health = client.get("/api/health").json()
                        self.assertTrue(health["ok"])
                        self.assertEqual(health["gateway"]["status"], "stopped")

                        # Studio management APIs must not be reachable from remote peers.
                        with TestClient(
                            app,
                            client=("192.0.2.20", 12345),
                            base_url="http://127.0.0.1",
                        ) as remote_client:
                            denied = remote_client.get("/api/health")
                            self.assertEqual(denied.status_code, 403)

                        # Reject DNS-rebinding/foreign Host headers even from local peers.
                        denied_host = client.get("/api/health", headers={"Host": "attacker.example"})
                        self.assertEqual(denied_host.status_code, 403)
                        denied_origin = client.post(
                            "/api/keys/add",
                            headers={"Origin": "https://attacker.example"},
                            json={"env_var": "GEMINI_API_KEY", "raw_keys": "attacker-key"},
                        )
                        self.assertEqual(denied_origin.status_code, 403)

                        # Add multi-keys for Gemini + single key for DeepSeek
                        r1 = client.post(
                            "/api/keys/add",
                            json={"env_var": "GEMINI_API_KEY", "raw_keys": "g-key-one,g-key-two"},
                        )
                        self.assertEqual(r1.status_code, 200, r1.text)
                        r2 = client.post(
                            "/api/keys/add",
                            json={"env_var": "DEEPSEEK_API_KEY", "raw_keys": "ds-key-one"},
                        )
                        self.assertEqual(r2.status_code, 200, r2.text)
                        keys = client.get("/api/keys").json()
                        gemini = next(p for p in keys["providers"] if p["provider"] == "gemini")
                        self.assertEqual(gemini["key_count"], 2)
                        self.assertEqual(gemini["keys"][0]["masked"], "g-ke...-one")

                        # Promote slot #2 to primary
                        promoted_res = client.post(
                            "/api/keys/promote",
                            json={"env_var": "GEMINI_API_KEY", "index": 2},
                        )
                        self.assertEqual(promoted_res.status_code, 200, promoted_res.text)
                        promoted = promoted_res.json()
                        gemini_after = next(
                            p for p in promoted["providers"] if p["provider"] == "gemini"
                        )
                        self.assertEqual(gemini_after["keys"][0]["masked"], "g-ke...-two")

                        # Reject non-provider env vars on /api/keys/add
                        for bad_var in ("PATH", "LITELLM_MASTER_KEY"):
                            bad_key = client.post(
                                "/api/keys/add",
                                json={"env_var": bad_var, "raw_keys": "bad-value"},
                            )
                            self.assertEqual(bad_key.status_code, 400)

                        # Studio must not expose its managed gateway on a public interface.
                        public_gateway = client.post(
                            "/api/gateway/start", json={"host": "0.0.0.0", "port": 4000}
                        )
                        self.assertEqual(public_gateway.status_code, 400)
                        public_restart = client.post(
                            "/api/gateway/restart", json={"host": "0.0.0.0", "port": 4000}
                        )
                        self.assertEqual(public_restart.status_code, 400)
                        public_settings = client.put("/api/settings", json={"host": "0.0.0.0"})
                        self.assertEqual(public_settings.status_code, 400)
                        bad_lang = client.put("/api/settings", json={"language": "fr"})
                        self.assertEqual(bad_lang.status_code, 400)

                        # Settings & Doctor & Integrations
                        saved_res = client.put(
                            "/api/settings", json={"language": "en", "port": 4055}
                        )
                        self.assertEqual(saved_res.status_code, 200, saved_res.text)
                        saved = saved_res.json()
                        self.assertEqual(saved["language"], "en")
                        self.assertEqual(saved["port"], 4055)

                        doc = client.get("/api/doctor?offline=true&allow_partial=true").json()
                        self.assertIn("checks", doc)

                        integ = client.get("/api/integrations").json()
                        self.assertTrue(len(integ["clients"]) >= 4)

                        # Chat CRUD + fallback streaming
                        chat = client.post("/api/chats", json={"title": "New Chat"}).json()
                        reply = client.post(
                            f"/api/chats/{chat['id']}/messages",
                            json={
                                "content": "Say hello",
                                "model": "smart-core",
                                "stream": False,
                            },
                        )
                        self.assertEqual(reply.status_code, 200)
                        assistant = reply.json()["assistant_message"]
                        self.assertEqual(assistant["content"], "Hello SmartCore")
                        self.assertEqual(assistant["is_fallback"], 1)

                        stats = client.get("/api/stats").json()
                        self.assertGreaterEqual(stats["total_requests"], 2)
                        self.assertGreaterEqual(stats["fallback_requests"], 1)

                        # Built-in fallback OpenAI-compatible gateway app
                        master_val = client.get("/api/keys").json()["master_key"]["value"]
                        gw_app = studio_api.create_gateway_app(
                            project_root=root,
                            config_path=cfg,
                            env_path=env_file,
                            stats_db_path=root / ".smartcore" / "stats.db",
                        )
                        with TestClient(gw_app) as gw_client:
                            self.assertEqual(
                                gw_client.get("/health/liveliness").status_code, 200
                            )
                            self.assertEqual(
                                gw_client.get("/v1/models").status_code, 401
                            )
                            models_res = gw_client.get(
                                "/v1/models",
                                headers={"Authorization": f"Bearer {master_val}"},
                            )
                            self.assertEqual(models_res.status_code, 200)
                            gw_chat = gw_client.post(
                                "/v1/chat/completions",
                                headers={"Authorization": f"Bearer {master_val}"},
                                json={
                                    "model": "smart-core",
                                    "temperature": None,
                                    "messages": [{"role": "user", "content": "hi"}],
                                },
                            )
                            self.assertEqual(gw_chat.status_code, 200)
                            self.assertEqual(
                                gw_chat.json()["choices"][0]["message"]["content"],
                                "Hello SmartCore",
                            )
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
