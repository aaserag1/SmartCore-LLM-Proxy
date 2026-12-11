from __future__ import annotations

import asyncio
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest


ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from browser_agent import BrowserSessionManager  # noqa: E402
import studio_api  # noqa: E402
from web_bridge import (  # noqa: E402
    BridgeConfigStore,
    DEFAULT_WEB_ADAPTERS,
    WebBridgeManager,
    detect_human_gate,
    detect_site_adapter_id,
    format_messages_for_web_chat,
)


class WebBridgeUnitTests(unittest.TestCase):
    def test_detect_site_adapter_id(self) -> None:
        self.assertEqual(detect_site_adapter_id("https://chat.deepseek.com/a/chat/s/1"), "deepseek")
        self.assertEqual(detect_site_adapter_id("https://gemini.google.com/app"), "gemini")
        self.assertEqual(detect_site_adapter_id("https://chatgpt.com/c/abc"), "chatgpt")
        self.assertEqual(detect_site_adapter_id("https://claude.ai/new"), "claude")
        self.assertEqual(detect_site_adapter_id("https://chat.qwen.ai/"), "qwen")
        self.assertEqual(detect_site_adapter_id("https://huggingface.co/chat"), "huggingchat")
        self.assertEqual(detect_site_adapter_id("https://my-local-ui.test/chat"), "custom")

    def test_detect_human_gate_blocks_challenges_and_logins(self) -> None:
        blocked, _ = detect_human_gate(
            title="Just a moment...",
            url="https://chat.deepseek.com",
            body_text="Checking your browser before accessing",
            challenge_markers=["[class*='cf-turnstile']"],
        )
        self.assertTrue(blocked)

        login_blocked, _ = detect_human_gate(
            title="Sign in",
            url="https://chat.example.com/login",
            body_text="Enter your password",
            has_password_input=True,
        )
        self.assertTrue(login_blocked)

        ok, reason = detect_human_gate(
            title="DeepSeek - Into the Unknown",
            url="https://chat.deepseek.com",
            body_text="Sure! Wait " + ("word " * 180) + "just a moment while I explain Cloudflare DNS.",
            has_password_input=False,
            challenge_markers=[],
        )
        self.assertFalse(ok)
        self.assertEqual(reason, "")

        cf_blocked, _ = detect_human_gate(
            title="Just a moment...",
            url="https://chat.deepseek.com",
            body_text="Checking security...",
            has_password_input=False,
            challenge_markers=[],
        )
        self.assertTrue(cf_blocked)

    def test_format_messages_for_web_chat(self) -> None:
        msgs = [
            {"role": "system", "content": "Be concise."},
            {"role": "user", "content": "Hi"},
            {"role": "assistant", "content": "Hello"},
            {"role": "user", "content": "Summarize"},
        ]
        with_history = format_messages_for_web_chat(msgs, send_history=True)
        self.assertIn("[System Instructions]", with_history)
        self.assertIn("Assistant: Hello", with_history)
        self.assertIn("[Current Request]\nSummarize", with_history)

        latest_only = format_messages_for_web_chat(msgs, send_history=False)
        self.assertNotIn("Assistant: Hello", latest_only)
        self.assertIn("Summarize", latest_only)

    def test_bridge_config_store_token_webhook_and_adapters(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = BridgeConfigStore(Path(tmp) / "bridge_config.json")
            cfg = store.load()
            self.assertTrue(cfg["pairing_token"].startswith("scb_"))
            self.assertTrue(store.verify_token(cfg["pairing_token"]))
            self.assertFalse(store.verify_token("wrong-token"))

            rotated = store.rotate_token()
            self.assertNotEqual(rotated, cfg["pairing_token"])
            self.assertTrue(store.verify_token(rotated))

            with self.assertRaises(ValueError):
                store.update({"webhook_url": "javascript:alert(1)"})

            updated = store.update({"webhook_url": "http://127.0.0.1:5678/hook", "rate_limit_ms": 900})
            self.assertEqual(updated["webhook_url"], "http://127.0.0.1:5678/hook")
            self.assertEqual(updated["rate_limit_ms"], 900)

            adapters = store.save_adapter(
                "local_chat",
                {
                    "name": "Local Ollama UI",
                    "url": "http://127.0.0.1:3000",
                    "input_selectors": ["#prompt"],
                    "response_selectors": [".reply"],
                },
            )
            self.assertIn("local_chat", adapters)
            self.assertEqual(adapters["local_chat"]["input_selectors"], ["#prompt"])

    def test_register_tabs_auto_corrects_stale_adapter_unless_manual(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            mgr = WebBridgeManager(
                browser_manager=BrowserSessionManager(media_dir=root, profile_dir=root / "profile"),
                config_path=root / "bridge_config.json",
                project_root=root,
            )
            mgr.handle_ws_message(
                "c1",
                {
                    "type": "register_tabs",
                    "tabs": [
                        {
                            "tab_id": "10",
                            "title": "Google Gemini",
                            "url": "https://gemini.google.com/app",
                            "adapter_id": "deepseek",
                            "manual_adapter": False,
                            "enabled": True,
                        },
                        {
                            "tab_id": "11",
                            "title": "Custom Locked",
                            "url": "https://gemini.google.com/app",
                            "adapter_id": "custom",
                            "manual_adapter": True,
                            "enabled": True,
                        },
                    ],
                },
            )
            targets = {t["id"]: t for t in mgr.list_targets()}
            self.assertEqual(targets["ext:10"]["adapter_id"], "gemini")
            self.assertEqual(targets["ext:11"]["adapter_id"], "custom")


class PlaywrightPersistentWebChatTests(unittest.TestCase):
    def test_persistent_web_chat_streams_and_stops_on_human_gate(self) -> None:
        if importlib.util.find_spec("playwright") is None:
            self.skipTest("Playwright is not installed in the validation-only environment")

        class FakeChatServerHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:
                return

            def do_GET(self) -> None:
                if self.path.startswith("/login"):
                    html = (
                        b"<!doctype html><html><head><title>Sign in</title></head>"
                        b"<body><form><input type='password' /></form></body></html>"
                    )
                else:
                    html = (
                        b"<!doctype html><html><head><title>Mock Web AI</title></head><body>"
                        b"<div id='msgs'></div>"
                        b"<textarea id='chat-input'></textarea>"
                        b"<button id='send-btn' onclick=\"(() => {"
                        b"const msgs = document.getElementById('msgs');"
                        b"const val = document.getElementById('chat-input').value;"
                        b"const el = document.createElement('div');"
                        b"el.className = 'assistant-msg';"
                        b"msgs.appendChild(el);"
                        b"el.innerText = 'Reply: ';"
                        b"setTimeout(() => { el.innerText = 'Reply: ' + val; }, 80);"
                        b"})()\">Send</button>"
                        b"</body></html>"
                    )
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(html)))
                self.end_headers()
                self.wfile.write(html)

        server = ThreadingHTTPServer(("127.0.0.1", 0), FakeChatServerHandler)
        port = server.server_address[1]
        threading.Thread(target=server.serve_forever, daemon=True).start()

        async def _exercise(tmp_dir: Path) -> None:
            mgr = BrowserSessionManager(media_dir=tmp_dir, profile_dir=tmp_dir / "profile")
            adapter = {
                **DEFAULT_WEB_ADAPTERS["custom"],
                "input_selectors": ["#chat-input"],
                "send_selectors": ["#send-btn"],
                "response_selectors": [".assistant-msg"],
                "stop_selectors": [],
            }
            try:
                # Reuse headless Playwright page as _persistent_page to exercise DOM logic without UI popup
                page = await mgr._ensure_page(headless=True)
                await page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded")
                mgr._persistent_page = page
                mgr._persistent_engine = "test-chromium"

                events: list[dict[str, object]] = []
                async for ev in mgr.prompt_persistent_chat(
                    prompt="Bridged Ping",
                    adapter=adapter,
                    timeout_s=15.0,
                    gate_detector=detect_human_gate,
                ):
                    events.append(ev)

                done_evs = [e for e in events if e["type"] == "done"]
                self.assertEqual(len(done_evs), 1, events)
                self.assertEqual(done_evs[0]["content"], "Reply: Bridged Ping")

                # Verify login page stops safely with needs_human_action
                await page.goto(f"http://127.0.0.1:{port}/login", wait_until="domcontentloaded")
                gate_events: list[dict[str, object]] = []
                async for ev in mgr.prompt_persistent_chat(
                    prompt="Should pause",
                    adapter=adapter,
                    timeout_s=5.0,
                    gate_detector=detect_human_gate,
                ):
                    gate_events.append(ev)
                self.assertEqual(gate_events[-1]["type"], "error")
                self.assertEqual(gate_events[-1]["code"], "needs_human_action")
            finally:
                mgr._persistent_page = None
                await mgr.close(include_persistent=True)

        try:
            with tempfile.TemporaryDirectory() as tmp:
                asyncio.run(_exercise(Path(tmp)))
        finally:
            server.shutdown()
            server.server_close()


class StudioApiWebBridgeTests(unittest.TestCase):
    def setUp(self) -> None:
        if importlib.util.find_spec("fastapi") is None:
            self.skipTest("FastAPI is not installed in the validation-only environment")

    def test_extension_ws_bridge_chat_companion_v1_and_webhook(self) -> None:
        from fastapi.testclient import TestClient

        webhook_hits: list[dict[str, object]] = []

        class WebhookReceiver(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:
                return

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length)
                webhook_hits.append(
                    {
                        "sig": self.headers.get("X-SmartCore-Signature", ""),
                        "body": json.loads(raw.decode("utf-8")),
                    }
                )
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"ok")

        wh_server = ThreadingHTTPServer(("127.0.0.1", 0), WebhookReceiver)
        wh_port = wh_server.server_address[1]
        threading.Thread(target=wh_server.serve_forever, daemon=True).start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                (root / ".env.example").write_text(
                    (ROOT / ".env.example").read_text(encoding="utf-8"),
                    encoding="utf-8",
                )
                (root / "config.yaml").write_text(
                    (ROOT / "config.yaml").read_text(encoding="utf-8"),
                    encoding="utf-8",
                )
                (root / "extension").mkdir()
                (root / "extension" / "manifest.json").write_text("{}", encoding="utf-8")

                app = studio_api.create_app(
                    project_root=root,
                    config_path=root / "config.yaml",
                    env_path=root / ".env",
                    chat_db_path=root / ".smartcore" / "chat.db",
                    stats_db_path=root / ".smartcore" / "stats.db",
                    media_db_path=root / ".smartcore" / "media.db",
                    settings_path=root / ".smartcore" / "settings.json",
                    bridge_config_path=root / ".smartcore" / "bridge_config.json",
                    dist_dir=root / "missing-dist",
                )

                with TestClient(app, client=("127.0.0.1", 12345), base_url="http://127.0.0.1") as client:
                    token_value = client.get("/api/session").json()["token"]
                    client.headers.update({"X-SmartCore-Studio-Token": token_value})
                    caps = client.get("/api/capabilities").json()
                    self.assertGreaterEqual(caps["phase"], 3)
                    self.assertTrue(any(m["id"] == "web_bridge" and m["status"] == "ready" for m in caps["modules"]))

                    status = client.get("/api/bridge/status").json()
                    token = status["pairing_token"]
                    self.assertTrue(token.startswith("scb_"))

                    wh_secret = "super-hook-secret"
                    upd = client.put(
                        "/api/bridge/settings",
                        json={
                            "webhook_url": f"http://127.0.0.1:{wh_port}/hook",
                            "webhook_secret": wh_secret,
                            "rate_limit_ms": 250,
                        },
                    )
                    self.assertEqual(upd.status_code, 200)

                    # Invalid extension origin without token must fail companion auth
                    bad_comp = client.post(
                        "/api/bridge/companion",
                        headers={"Origin": "chrome-extension://abcdefabcdefabcdefabcdefabcdefab"},
                        json={"prompt": "hi"},
                    )
                    self.assertEqual(bad_comp.status_code, 401)
                    # Unrelated local origin without token must also be rejected
                    local_comp = client.post(
                        "/api/bridge/companion",
                        headers={
                            "Origin": "http://localhost:3000",
                            "X-SmartCore-Studio-Token": "",
                        },
                        json={"prompt": "hi"},
                    )
                    self.assertEqual(local_comp.status_code, 403)

                    # Connect mock Chrome Extension WebSocket with valid pairing token
                    with client.websocket_connect(f"/api/bridge/ws?token={token}") as ws:
                        ws.send_json(
                            {
                                "type": "register_tabs",
                                "tabs": [
                                    {
                                        "tab_id": "99",
                                        "title": "DeepSeek Chat",
                                        "url": "https://chat.deepseek.com",
                                        "enabled": True,
                                    }
                                ],
                            }
                        )

                        # Pump extension replies in a worker thread while TestClient makes HTTP calls
                        stop_flag = threading.Event()
                        mode_holder = {"mode": "ok", "last_prompt": ""}

                        def _extension_responder() -> None:
                            while not stop_flag.is_set():
                                try:
                                    req = ws.receive_json()
                                except Exception:
                                    break
                                if req.get("type") != "prompt_request":
                                    continue
                                mode_holder["last_prompt"] = str(req.get("prompt") or "")
                                rid = req["request_id"]
                                if mode_holder["mode"] == "human_gate":
                                    ws.send_json(
                                        {
                                            "type": "prompt_needs_human",
                                            "request_id": rid,
                                            "message": "Verification check required in tab.",
                                        }
                                    )
                                    continue
                                if mode_holder["mode"] == "replace":
                                    ws.send_json({"type": "prompt_delta", "request_id": rid, "content": "JSON\nDraft "})
                                    ws.send_json({"type": "prompt_replace", "request_id": rid, "content": "Clean Replace Answer"})
                                    ws.send_json({"type": "prompt_done", "request_id": rid, "content": "Clean Replace Answer"})
                                    continue
                                ws.send_json({"type": "prompt_delta", "request_id": rid, "content": "DeepSeek "})
                                ws.send_json({"type": "prompt_delta", "request_id": rid, "content": "Web Answer"})
                                ws.send_json({"type": "prompt_done", "request_id": rid, "content": "DeepSeek Web Answer"})

                        # 1) Chat Studio message routed to bridge/ext:99
                        chat = client.post("/api/chats", json={"title": "Bridge Test"}).json()

                        # Run responder in thread only during HTTP calls (TestClient WS isn't thread-safe concurrently on receive without careful ordering),
                        # OR trigger responder step-by-step via TestClient! Wait: let's test synchronous-order or background thread carefully:
                        # In Starlette TestClient, portal executes ASGI while send/receive can wait on Portal. Using one thread works cleanly if started cleanly.
                        worker = threading.Thread(target=_extension_responder, daemon=True)
                        worker.start()

                        health = client.get("/api/health").json()
                        self.assertIn("bridge/ext:99", health["models"])
                        self.assertIn("bridge/auto", health["bridge_models"])

                        chat_res = client.post(
                            f"/api/chats/{chat['id']}/messages",
                            json={
                                "content": "Explain SmartCore Bridge",
                                "model": "bridge/ext:99",
                                "stream": False,
                            },
                        )
                        self.assertEqual(chat_res.status_code, 200, chat_res.text)
                        assistant_msg = chat_res.json()["assistant_message"]
                        self.assertEqual(assistant_msg["content"], "DeepSeek Web Answer")
                        self.assertEqual(assistant_msg["provider"], "web_bridge")
                        self.assertEqual(assistant_msg["key_label"], "ext:99")

                        # 2) OpenAI /v1/chat/completions via Bridge
                        master_val = client.get("/api/keys").json()["master_key"]["value"]
                        v1_models = client.get(
                            "/v1/models",
                            headers={"Authorization": f"Bearer {master_val}"},
                        ).json()
                        model_ids = [item["id"] for item in v1_models["data"]]
                        self.assertIn("bridge/auto", model_ids)

                        v1_reply = client.post(
                            "/v1/chat/completions",
                            headers={"Authorization": f"Bearer {master_val}"},
                            json={
                                "model": "bridge/auto",
                                "messages": [{"role": "user", "content": "Hello from Cursor"}],
                            },
                        )
                        self.assertEqual(v1_reply.status_code, 200, v1_reply.text)
                        self.assertEqual(
                            v1_reply.json()["choices"][0]["message"]["content"],
                            "DeepSeek Web Answer",
                        )

                        # 3) Side Panel Companion endpoint + Chat history sync
                        comp_res = client.post(
                            "/api/bridge/companion",
                            headers={"X-SmartCore-Bridge-Token": token},
                            json={
                                "mode": "summarize",
                                "page_title": "Docs Page",
                                "page_url": "https://example.com/docs",
                                "page_text": "SmartCore bridges web AI tabs locally.",
                                "model": "bridge/auto",
                                "save_to_chat": True,
                                "stream": False,
                            },
                        )
                        self.assertEqual(comp_res.status_code, 200, comp_res.text)
                        self.assertEqual(comp_res.json()["content"], "DeepSeek Web Answer")
                        self.assertTrue(comp_res.json()["conversation_id"])

                        trans_res = client.post(
                            "/api/bridge/companion",
                            headers={"X-SmartCore-Bridge-Token": token},
                            json={
                                "mode": "translate_ar",
                                "selection": "Selected English snippet",
                                "page_title": "Docs Page",
                                "page_url": "https://example.com/docs",
                                "model": "bridge/auto",
                                "save_to_chat": False,
                                "stream": False,
                            },
                        )
                        self.assertEqual(trans_res.status_code, 200, trans_res.text)
                        self.assertIn("Arabic", mode_holder["last_prompt"])
                        self.assertIn("Selected English snippet", mode_holder["last_prompt"])

                        # 4) Verify Outbound Webhook received HMAC-signed chat.completed events
                        self.assertGreaterEqual(len(webhook_hits), 1)
                        last_hit = webhook_hits[-1]
                        self.assertEqual(last_hit["body"]["event"], "chat.completed")
                        self.assertTrue(str(last_hit["sig"]).startswith("sha256="))

                        # 4b) Verify prompt_replace cleans up final reply & OpenAI SSE stream
                        mode_holder["mode"] = "replace"
                        rep_res = client.post(
                            f"/api/chats/{chat['id']}/messages",
                            json={"content": "Test replace", "model": "bridge/auto", "stream": False},
                        )
                        self.assertEqual(rep_res.status_code, 200, rep_res.text)
                        self.assertEqual(
                            rep_res.json()["assistant_message"]["content"],
                            "Clean Replace Answer",
                        )
                        sse_res = client.post(
                            "/v1/chat/completions",
                            headers={"Authorization": f"Bearer {master_val}"},
                            json={
                                "model": "bridge/auto",
                                "messages": [{"role": "user", "content": "Stream replace"}],
                                "stream": True,
                            },
                        )
                        self.assertEqual(sse_res.status_code, 200, sse_res.text)
                        self.assertIn("Clean Replace Answer", sse_res.text)

                        # 5) Human-gate pauses cleanly and reports 502 without bypassing
                        mode_holder["mode"] = "human_gate"
                        blocked_res = client.post(
                            "/api/bridge/test",
                            json={"target_model": "bridge/auto", "prompt": "hi"},
                        )
                        self.assertEqual(blocked_res.status_code, 502)
                        self.assertIn("Verification check", blocked_res.json()["detail"])

                        stop_flag.set()
                        ws.close()
        finally:
            wh_server.shutdown()
            wh_server.server_close()


if __name__ == "__main__":
    unittest.main()
