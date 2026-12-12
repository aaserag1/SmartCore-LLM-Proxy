from __future__ import annotations

import asyncio
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from computer_agent import (  # noqa: E402
    ComputerUseManager,
    assess_terminal_risk,
    get_system_info,
    list_os_directory,
    list_processes,
    run_terminal_command,
    run_computer_chat_turn,
)
import studio_api  # noqa: E402


class ComputerUseUnitTests(unittest.TestCase):
    def test_screen_capture_is_a_vision_part_in_the_next_model_step(self) -> None:
        png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            media = root / "computer"
            media.mkdir()
            (media / "screen_mock.png").write_bytes(png)
            manager = ComputerUseManager(root / "actions.json", root)
            frames = []

            async def model(messages):
                frames.append(list(messages))
                command = {"tool": "capture_screen"} if len(frames) == 1 else {"tool": "done", "answer": "Screen inspected."}
                yield {"type": "done", "content": json.dumps(command)}

            async def run():
                return [event async for event in run_computer_chat_turn(
                    computer_manager=manager, conversation_id="test", history=[{"role": "user", "content": "Inspect the desktop"}],
                    media_root=root, allow_mutations=False, llm_runner=model,
                )]

            with patch("computer_agent.capture_screen", return_value={
                "file_name": "screen_mock.png", "file_url": "/api/media/files/computer/screen_mock.png",
                "width": 1, "height": 1, "origin_x": -100, "origin_y": 0,
            }), patch("computer_agent.get_system_info", return_value={"hostname": "test"}):
                events = asyncio.run(run())
            observation = frames[1][-1]["content"]
            self.assertIn('"origin_x": -100', observation[0]["text"])
            self.assertEqual(observation[1], {
                "type": "image_url", "image_url": {"url": "data:image/png;base64," + base64.b64encode(png).decode()},
            })
            self.assertIn("Screen inspected.", events[-1]["content"])
            self.assertNotIn("base64", events[-1]["content"])

    def test_system_info_and_process_list_return_expected_fields(self) -> None:
        info = get_system_info()
        self.assertIn("os", info)
        self.assertIn("hostname", info)
        self.assertGreaterEqual(info["cpu_count"], 1)
        self.assertTrue(info["user_dirs"]["home"])
        self.assertGreaterEqual(len(info["drives"]), 1)

        procs = list_processes(limit=10)
        self.assertIsInstance(procs, list)
        self.assertGreaterEqual(len(procs), 1)
        self.assertIn("pid", procs[0])
        self.assertIn("name", procs[0])
        self.assertIn("memory_mb", procs[0])

    def test_list_os_directory_blocks_sensitive_subpaths_and_secrets(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base / ".ssh").mkdir()
            (base / ".ssh" / "id_rsa").write_text("PRIVATE", encoding="utf-8")
            (base / ".env").write_text("SECRET=1", encoding="utf-8")
            (base / "key.pem").write_text("KEY", encoding="utf-8")
            (base / "readme.txt").write_text("hello", encoding="utf-8")
            (base / "notes").mkdir()

            res = list_os_directory(str(base))
            names = {e["name"] for e in res["entries"]}
            self.assertIn("readme.txt", names)
            self.assertIn("notes", names)
            self.assertNotIn(".ssh", names)
            self.assertNotIn(".env", names)
            self.assertNotIn("key.pem", names)

            with self.assertRaises(ValueError):
                list_os_directory(str(base / ".ssh"))

    def test_risk_assessment_and_computer_manager_approval_flow(self) -> None:
        self.assertEqual(assess_terminal_risk("Get-Date"), "normal")
        self.assertEqual(assess_terminal_risk("rm -rf /"), "high")
        self.assertEqual(assess_terminal_risk("format D: /q"), "high")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            mgr = ComputerUseManager(
                state_path=root / ".smartcore" / "computer_actions.json",
                media_root=root / ".smartcore" / "media",
            )
            proposed = mgr.propose_action(
                conversation_id="conv1",
                tool_name="run_terminal",
                args={"command": "Get-Date", "cwd": str(root)},
                reason="Check system clock",
            )
            self.assertTrue(proposed["id"].startswith("pc_"))
            self.assertEqual(proposed["status"], "pending")
            self.assertEqual(proposed["risk_level"], "normal")

            risky = mgr.propose_action(
                conversation_id="conv1",
                tool_name="run_terminal",
                args={"command": "Stop-Computer -Force"},
                reason="Risky test",
            )
            self.assertEqual(risky["risk_level"], "high")
            rejected = mgr.reject_action(risky["id"])
            self.assertEqual(rejected["status"], "rejected")

            app_with_args = mgr.propose_action(
                conversation_id="conv1",
                tool_name="open_app",
                args={
                    "app": "powershell",
                    "args": ["-Command", "Remove-Item -Recurse C:\\tmp\\demo"],
                },
                reason="Open app with args",
            )
            self.assertIn("args=-Command Remove-Item -Recurse", app_with_args["preview"])
            self.assertEqual(app_with_args["risk_level"], "high")

            # Use injected executor for pointer control so test never jolts real mouse cursor
            mouse_act = mgr.propose_action(
                conversation_id="conv1",
                tool_name="mouse_action",
                args={"action": "click", "x": 120, "y": 240, "button": "left"},
                reason="Mock click",
            )
            import asyncio

            executed = asyncio.run(
                mgr.approve_action(
                    mouse_act["id"],
                    executor=lambda tool, args: json.dumps({"tool": tool, "x": args["x"], "y": args["y"]}),
                )
            )
            self.assertEqual(executed["status"], "executed")
            self.assertIn("120", executed["output"])

            # Verify persistence across manager reload
            mgr2 = ComputerUseManager(
                state_path=root / ".smartcore" / "computer_actions.json",
                media_root=root / ".smartcore" / "media",
            )
            reloaded = mgr2.get_action(mouse_act["id"])
            assert reloaded is not None
            self.assertEqual(reloaded["status"], "executed")

    def test_run_terminal_command_executes_in_validated_cwd(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            py_cmd = f'"{sys.executable}" -c "print(\'SMARTCORE_PC_OK\')"'
            if sys.platform == "win32":
                py_cmd = f'& "{sys.executable}" -c "print(\'SMARTCORE_PC_OK\')"'
            res = run_terminal_command(py_cmd, cwd=tmp)
            self.assertEqual(res["returncode"], 0)
            self.assertIn("SMARTCORE_PC_OK", res["output"])


class StudioApiComputerUseTests(unittest.TestCase):
    def setUp(self) -> None:
        if importlib.util.find_spec("fastapi") is None:
            self.skipTest("FastAPI is not installed in the validation-only environment")

    def test_computer_endpoints_chat_approval_and_media_route(self) -> None:
        from fastapi.testclient import TestClient

        call_count = {"n": 0}
        requests = []
        py_cmd = (
            f'& "{sys.executable}" -c "import sys; print(40+2); print(8*9, file=sys.stderr)"'
            if sys.platform == "win32"
            else f'"{sys.executable}" -c "import sys; print(40+2); print(8*9, file=sys.stderr)"'
        )

        class MockComputerLLM(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:
                return

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                requests.append(json.loads(self.rfile.read(length)))
                call_count["n"] += 1
                if call_count["n"] == 1:
                    content = json.dumps({"tool": "get_system_info"})
                elif call_count["n"] == 2:
                    content = json.dumps(
                        {
                            "tool": "run_terminal",
                            "command": py_cmd,
                            "reason": "Run math check in terminal",
                        }
                    )
                else:
                    content = json.dumps({"tool": "done", "answer": "Done."})

                body = (
                    f"data: {json.dumps({'id': '1', 'model': 'mock-pc', 'choices': [{'delta': {'content': content}}]})}\n\n"
                    f"data: {json.dumps({'id': '1', 'model': 'mock-pc', 'choices': [{'delta': {}, 'finish_reason': 'stop'}], 'usage': {'total_tokens': 10}})}\n\n"
                    "data: [DONE]\n\n"
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = ThreadingHTTPServer(("127.0.0.1", 0), MockComputerLLM)
        port = server.server_address[1]
        threading.Thread(target=server.serve_forever, daemon=True).start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp) / "studio"
                root.mkdir()
                (root / ".env.example").write_text(
                    (ROOT / ".env.example").read_text(encoding="utf-8"),
                    encoding="utf-8",
                )
                cfg = root / "config.yaml"
                cfg.write_text(
                    f"""model_list:
  - model_name: smart-core
    litellm_params:
      model: openai/mock-pc
      api_base: http://127.0.0.1:{port}/v1
      api_key: os.environ/GEMINI_API_KEY
general_settings:
  master_key: os.environ/LITELLM_MASTER_KEY
""",
                    encoding="utf-8",
                )

                # PowerShell on Windows requires OS environment values to load its runtime.
                test_env = {
                    key: value for key, value in os.environ.items()
                    if key.upper() in {"SYSTEMROOT", "WINDIR", "COMSPEC", "PATH", "PATHEXT",
                                       "TEMP", "TMP", "SYSTEMDRIVE", "PROGRAMFILES",
                                       "USERPROFILE", "LOCALAPPDATA", "APPDATA"}
                }
                test_env["GEMINI_API_KEY"] = "fake-key"
                with patch.dict("os.environ", test_env, clear=True):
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
                        computer_state_path=root / ".smartcore" / "computer_actions.json",
                        dist_dir=root / "missing-dist",
                    )
                    with TestClient(app, client=("127.0.0.1", 12345), base_url="http://127.0.0.1") as client:
                        token = client.get("/api/session").json()["token"]
                        client.headers.update({"X-SmartCore-Studio-Token": token})
                        client.post(
                            "/api/keys/add",
                            json={"env_var": "GEMINI_API_KEY", "raw_keys": "fake-key"},
                        )
                        caps = client.get("/api/capabilities").json()
                        self.assertEqual(caps["phase"], 5)
                        self.assertTrue(
                            any(m["id"] == "computer_use" and m["status"] == "ready" for m in caps["modules"])
                        )

                        st = client.get("/api/computer/status")
                        self.assertEqual(st.status_code, 200, st.text)
                        self.assertIn("quick_apps", st.json())
                        self.assertGreaterEqual(len(st.json()["quick_apps"]), 5)

                        # Serve /api/media/files/computer/<png>
                        comp_dir = root / ".smartcore" / "media" / "computer"
                        comp_dir.mkdir(parents=True, exist_ok=True)
                        (comp_dir / "screen_test.png").write_bytes(b"\x89PNG\r\n\x1a\n")
                        img_res = client.get("/api/media/files/computer/screen_test.png")
                        self.assertEqual(img_res.status_code, 200)

                        # Chat turn in use_computer=True pauses for approval on run_terminal
                        chat = client.post("/api/chats", json={"title": "PC Control"}).json()
                        msg_res = client.post(
                            f"/api/chats/{chat['id']}/messages",
                            json={
                                "content": "Check PC info and run python 40+2",
                                "model": "smart-core",
                                "use_computer": True,
                                "allow_workspace_mutations": True,
                                "stream": False,
                            },
                        )
                        self.assertEqual(msg_res.status_code, 200, msg_res.text)
                        assistant_msg = msg_res.json()["assistant_message"]
                        pending = assistant_msg["meta"]["pending_actions"]
                        self.assertEqual(len(pending), 1)
                        self.assertEqual(pending[0]["scope"], "computer")
                        self.assertEqual(pending[0]["status"], "pending")

                        action_id = pending[0]["id"]
                        other = client.post("/api/chats", json={"title": "Other chat"}).json()
                        self.assertEqual(
                            client.post(f"/api/chats/{other['id']}/terminal-actions/{action_id}/approve").status_code,
                            404,
                        )
                        self.assertEqual(client.post(f"/api/chats/{other['id']}/messages", json={
                            "content": "", "resume_action_id": action_id, "stream": False,
                        }).status_code, 404)

                        # A single approval runs the command and saves its follow-up reply.
                        approve_path = f"/api/chats/{chat['id']}/terminal-actions/{action_id}/approve"
                        approved = client.post(approve_path)
                        self.assertEqual(approved.status_code, 200, approved.text)
                        self.assertEqual(approved.json()["continuation_error"], "")
                        action = approved.json()["action"]
                        self.assertEqual(action["status"], "executed")
                        output = action["output"].replace("\r\n", "\n")
                        self.assertIn("[exit=0 |", output)
                        self.assertIn("\n42\n", output)
                        self.assertIn("[stderr]\n72", output)
                        reply = client.get(f"/api/chats/{chat['id']}").json()["messages"][-1]
                        self.assertEqual(reply["content"], "Done.")
                        self.assertEqual(reply["meta"]["resumed_action_id"], action_id)
                        model_input = requests[-1]["messages"][-1]["content"]
                        self.assertIn("Check PC info and run python 40+2", model_input)
                        self.assertIn('"status": "executed"', model_input)
                        self.assertIn("42", model_input)
                        self.assertIn("[stderr]", model_input)
                        self.assertIn("72", model_input)
                        self.assertEqual(client.post(approve_path).status_code, 409)
                        resume = {"content": "", "resume_action_id": action_id, "stream": False}
                        self.assertEqual(client.post(f"/api/chats/{chat['id']}/messages", json=resume).status_code, 409)
                        self.assertEqual(call_count["n"], 3)

                        # Direct console execution endpoint works as well
                        term_res = client.post(
                            "/api/computer/terminal",
                            json={"command": py_cmd, "cwd": str(root)},
                        )
                        self.assertEqual(term_res.status_code, 200, term_res.text)
                        self.assertIn("42", term_res.json()["output"])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
