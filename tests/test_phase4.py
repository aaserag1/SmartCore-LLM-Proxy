from __future__ import annotations

import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile


ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from chat_engine import ChatStore  # noqa: E402
import studio_api  # noqa: E402
from workspace_agent import (  # noqa: E402
    WorkspaceManager,
    _parse_workspace_tool_json,
    list_workspace_tree,
    read_workspace_file,
    resolve_workspace_path,
    search_workspace_text,
    validate_workspace_root,
)


class WorkspaceSandboxUnitTests(unittest.TestCase):
    def test_validate_and_resolve_blocks_traversal_and_secrets(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp) / "project"
            ws.mkdir()
            (ws / "src").mkdir()
            (ws / "src" / "app.py").write_text("print('hello')\n", encoding="utf-8")
            (ws / ".env").write_text("SECRET=123\n", encoding="utf-8")
            (ws / "private.pem").write_text("KEY", encoding="utf-8")
            (ws / ".git").mkdir()
            (ws / ".git" / "config").write_text("[core]\n", encoding="utf-8")
            (ws / ".smartcore").mkdir()
            (ws / ".smartcore" / "bridge_config.json").write_text('{"pairing_token":"scb_x"}', encoding="utf-8")

            validated = validate_workspace_root(str(ws))
            self.assertEqual(validated, ws.resolve())

            with self.assertRaises(ValueError):
                validate_workspace_root(str(Path(tmp) / "missing_dir"))

            with self.assertRaises(ValueError):
                resolve_workspace_path(validated, "../outside.txt")

            with self.assertRaises(ValueError):
                resolve_workspace_path(validated, ".env")

            with self.assertRaises(ValueError):
                resolve_workspace_path(validated, "private.pem")

            with self.assertRaises(ValueError):
                resolve_workspace_path(validated, ".git/config")

            with self.assertRaises(ValueError):
                read_workspace_file(validated, ".smartcore/bridge_config.json")

            tree = list_workspace_tree(validated)
            paths = [e["path"] for e in tree["entries"]]
            self.assertIn("src/app.py", paths)
            self.assertNotIn(".env", paths)
            self.assertNotIn("private.pem", paths)

            read_res = read_workspace_file(validated, "src/app.py")
            self.assertIn("1: print('hello')", read_res["content"])

            search_res = search_workspace_text(validated, "hello")
            self.assertEqual(len(search_res["matches"]), 1)
            self.assertEqual(search_res["matches"][0]["path"], "src/app.py")

    def test_propose_approve_edit_and_reject_command(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp) / "proj"
            ws.mkdir()
            (ws / "hello.txt").write_text("alpha\nbeta\n", encoding="utf-8")
            mgr = WorkspaceManager(Path(tmp) / "workspaces.json")

            mgr.register_folder(str(ws))
            self.assertEqual(len(mgr.recent_folders()), 1)

            edit_act = mgr.propose_action(
                conversation_id="c1",
                workspace_root=ws.resolve(),
                tool_name="edit_file",
                args={"path": "hello.txt", "target": "beta", "replacement": "gamma"},
                reason="Update beta to gamma",
            )
            self.assertEqual(edit_act["status"], "pending")
            self.assertIn("-beta", edit_act["preview"])
            self.assertIn("+gamma", edit_act["preview"])

            executed = asyncio.run(mgr.approve_action(edit_act["id"]))
            self.assertEqual(executed["status"], "executed")
            self.assertEqual((ws / "hello.txt").read_text(encoding="utf-8"), "alpha\ngamma\n")

            cmd_act = mgr.propose_action(
                conversation_id="c1",
                workspace_root=ws.resolve(),
                tool_name="run_command",
                args={"command": "echo hi"},
                reason="Test cmd",
            )
            rejected = mgr.reject_action(cmd_act["id"])
            self.assertEqual(rejected["status"], "rejected")

    def test_chat_store_persists_message_meta_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = ChatStore(Path(tmp) / "chat.db")
            conv = store.create_conversation(title="Workspace Chat", model="smart-core")
            store.add_message(
                conv["id"],
                role="assistant",
                content="Checked project.",
                provider="workspace_agent",
                meta={"tool_trace": [{"step": 1, "tool": "read_file", "summary": "Read app.py"}]},
            )
            detail = store.get_conversation(conv["id"])
            assert detail is not None
            self.assertEqual(detail["messages"][0]["meta"]["tool_trace"][0]["tool"], "read_file")

    def test_parse_workspace_tool_json_handles_gemini_chrome_and_multiple_objects(self) -> None:
        noisy = (
            "JSON\n"
            '{"tool":"read_file","path":"bridge_content.js","start_line":1,"end_line":160}\n'
            "تحب نراجع كمان background.js؟ نعم\n"
            'JSON{"tool":"done","answer":"لا يا عادل لسه موصلش"}'
        )
        parsed = _parse_workspace_tool_json(noisy)
        self.assertIsNotNone(parsed)
        assert parsed is not None
        self.assertEqual(parsed["tool"], "read_file")
        self.assertEqual(parsed["path"], "bridge_content.js")

        done_with_prefix = 'JSON\n{"tool":"done","answer":"تمت قراءة الملف بنجاح."}'
        parsed_done = _parse_workspace_tool_json(done_with_prefix)
        self.assertIsNotNone(parsed_done)
        assert parsed_done is not None
        self.assertEqual(parsed_done["tool"], "done")
        self.assertEqual(parsed_done["answer"], "تمت قراءة الملف بنجاح.")


class StudioApiWorkspaceAndExtensionZipTests(unittest.TestCase):
    def setUp(self) -> None:
        if importlib.util.find_spec("fastapi") is None:
            self.skipTest("FastAPI is not installed in the validation-only environment")

    def test_workspace_endpoints_tool_loop_approval_and_extension_zip(self) -> None:
        from fastapi.testclient import TestClient

        call_count = {"n": 0}

        class MockWorkspaceLLM(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:
                return

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                _ = self.rfile.read(length)
                call_count["n"] += 1
                if call_count["n"] == 1:
                    content = json.dumps({"tool": "read_file", "path": "notes.txt", "start_line": 1, "end_line": 20})
                elif call_count["n"] == 2:
                    content = json.dumps(
                        {
                            "tool": "edit_file",
                            "path": "notes.txt",
                            "target": "old-line",
                            "replacement": "new-line",
                            "reason": "Replace placeholder line",
                        }
                    )
                else:
                    content = json.dumps({"tool": "done", "answer": "Done."})

                body = (
                    f"data: {json.dumps({'id': '1', 'model': 'mock-ws', 'choices': [{'delta': {'content': content}}]})}\n\n"
                    f"data: {json.dumps({'id': '1', 'model': 'mock-ws', 'choices': [{'delta': {}, 'finish_reason': 'stop'}], 'usage': {'total_tokens': 12}})}\n\n"
                    "data: [DONE]\n\n"
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = ThreadingHTTPServer(("127.0.0.1", 0), MockWorkspaceLLM)
        port = server.server_address[1]
        threading.Thread(target=server.serve_forever, daemon=True).start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp) / "studio"
                root.mkdir()
                ws = Path(tmp) / "my_folder"
                ws.mkdir()
                (ws / "notes.txt").write_text("header\nold-line\n", encoding="utf-8")

                (root / ".env.example").write_text(
                    (ROOT / ".env.example").read_text(encoding="utf-8"),
                    encoding="utf-8",
                )
                cfg = root / "config.yaml"
                cfg.write_text(
                    f"""model_list:
  - model_name: smart-core
    litellm_params:
      model: openai/mock-ws
      api_base: http://127.0.0.1:{port}/v1
      api_key: os.environ/GEMINI_API_KEY
general_settings:
  master_key: os.environ/LITELLM_MASTER_KEY
""",
                    encoding="utf-8",
                )
                # Copy real extension directory so extension.zip endpoint returns actual bundle
                ext_target = root / "extension"
                ext_target.mkdir()
                (ext_target / "manifest.json").write_text(
                    (ROOT / "extension" / "manifest.json").read_text(encoding="utf-8"),
                    encoding="utf-8",
                )

                with patch.dict("os.environ", {"GEMINI_API_KEY": "fake-key"}, clear=True):
                    app = studio_api.create_app(
                        project_root=root,
                        config_path=cfg,
                        env_path=root / ".env",
                        chat_db_path=root / ".smartcore" / "chat.db",
                        stats_db_path=root / ".smartcore" / "stats.db",
                        media_db_path=root / ".smartcore" / "media.db",
                        settings_path=root / ".smartcore" / "settings.json",
                        bridge_config_path=root / ".smartcore" / "bridge_config.json",
                        workspace_state_path=root / ".smartcore" / "workspaces.json",
                        dist_dir=root / "missing-dist",
                    )
                    with TestClient(app, client=("127.0.0.1", 12345), base_url="http://127.0.0.1") as client:
                        token = client.get("/api/session").json()["token"]
                        client.headers.update({"X-SmartCore-Studio-Token": token})
                        key_res = client.post(
                            "/api/keys/add",
                            json={"env_var": "GEMINI_API_KEY", "raw_keys": "fake-key"},
                        )
                        self.assertEqual(key_res.status_code, 200)
                        caps = client.get("/api/capabilities").json()
                        self.assertGreaterEqual(caps["phase"], 4)
                        self.assertTrue(
                            any(m["id"] == "workspace_agent" and m["status"] == "ready" for m in caps["modules"])
                        )

                        # Extension ZIP bundle endpoint
                        zip_res = client.get("/api/bridge/extension.zip")
                        self.assertEqual(zip_res.status_code, 200)
                        with zipfile.ZipFile(io.BytesIO(zip_res.content)) as zf:
                            self.assertIn("smartcore-extension/manifest.json", zf.namelist())

                        # Open folder & read file endpoints
                        opened = client.post("/api/workspace/open", json={"path": str(ws)})
                        self.assertEqual(opened.status_code, 200, opened.text)
                        self.assertEqual(opened.json()["name"], "my_folder")

                        f_res = client.get("/api/workspace/file", params={"root": str(ws), "path": "notes.txt"})
                        self.assertEqual(f_res.status_code, 200)
                        self.assertIn("old-line", f_res.json()["content"])

                        # Workspace Chat Turn -> reads notes.txt then proposes edit_file (awaits approval!)
                        chat = client.post("/api/chats", json={"title": "Folder Task"}).json()
                        msg_res = client.post(
                            f"/api/chats/{chat['id']}/messages",
                            json={
                                "content": "Update notes.txt please",
                                "model": "smart-core",
                                "workspace_root": str(ws),
                                "allow_workspace_mutations": True,
                                "stream": False,
                            },
                        )
                        self.assertEqual(msg_res.status_code, 200, msg_res.text)
                        assistant_msg = msg_res.json()["assistant_message"]
                        pending = assistant_msg["meta"]["pending_actions"]
                        self.assertEqual(len(pending), 1)
                        action_id = pending[0]["id"]
                        # Before approval, file is untouched!
                        self.assertIn("old-line", (ws / "notes.txt").read_text(encoding="utf-8"))

                        # Approve -> executes edit cleanly!
                        app_res = client.post(f"/api/workspace/actions/{action_id}/approve")
                        self.assertEqual(app_res.status_code, 200, app_res.text)
                        self.assertEqual(app_res.json()["status"], "executed")
                        self.assertIn("new-line", (ws / "notes.txt").read_text(encoding="utf-8"))
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
