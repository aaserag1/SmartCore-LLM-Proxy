from __future__ import annotations

import asyncio
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from command_runner import (  # noqa: E402
    CommandCancelledError,
    CommandRun,
    get_run,
    run_command_blocking,
    stream_action_output,
)
from computer_agent import ComputerUseManager, run_terminal_command  # noqa: E402
from workspace_agent import WorkspaceManager  # noqa: E402

PY = f'"{sys.executable}"'


def _py(code: str) -> str:
    """Shell command (cmd.exe / sh) running an inline Python snippet."""
    return f'{PY} -c "{code}"'


async def _wait_for_run(action_id: str, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while get_run(action_id) is None:
        if time.monotonic() > deadline:
            raise AssertionError("command never started")
        await asyncio.sleep(0.05)


class CommandRunnerTests(unittest.TestCase):
    def test_blocking_run_captures_stdout_stderr_and_exit_code(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            result = run_command_blocking(
                _py("import sys; print('OUT_OK'); print('ERR_OK', file=sys.stderr); sys.exit(3)"),
                cwd=tmp,
                shell=True,
                timeout_s=30,
            )
        self.assertEqual(result.returncode, 3)
        self.assertIn("OUT_OK", result.stdout)
        self.assertIn("ERR_OK", result.stderr)
        self.assertIn("[stderr]", result.combined())
        self.assertFalse(result.cancelled)
        self.assertFalse(result.timed_out)

    def test_timeout_kills_command(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            started = time.monotonic()
            run = CommandRun(_py("import time; time.sleep(30)"), cwd=tmp, shell=True, timeout_s=1)
            run.start()
            result = run.wait()
        self.assertTrue(result.timed_out)
        self.assertLess(time.monotonic() - started, 15)

    def test_large_output_is_bounded_head_and_tail(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            result = run_command_blocking(
                _py("print('FIRST'); [print('x' * 100) for _ in range(2000)]; print('LAST')"),
                cwd=tmp,
                shell=True,
                timeout_s=60,
            )
        self.assertIn("FIRST", result.stdout)
        self.assertIn("LAST", result.stdout)
        self.assertIn("[output trimmed]", result.stdout)
        self.assertLess(len(result.stdout), 13_000)


class WorkspaceCommandStreamingTests(unittest.TestCase):
    def _manager(self, tmp: str) -> tuple[WorkspaceManager, Path]:
        ws = Path(tmp) / "proj"
        ws.mkdir()
        return WorkspaceManager(Path(tmp) / "workspaces.json"), ws.resolve()

    def test_run_command_streams_output_before_exit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr, ws = self._manager(tmp)
            script = ws / "ticker.py"
            script.write_text("import time\nfor i in range(3):\n    print('line', i)\n    time.sleep(0.4)\n", encoding="utf-8")
            act = mgr.propose_action(
                conversation_id="c1",
                workspace_root=ws,
                tool_name="run_command",
                args={"command": f'{PY} ticker.py'},
            )

            async def scenario() -> tuple[list[dict], dict]:
                approve = asyncio.create_task(mgr.approve_action(act["id"]))
                events = [ev async for ev in stream_action_output(act["id"], mgr.get_action, poll_s=0.05)]
                return events, await approve

            events, final = asyncio.run(scenario())

        types = [ev["type"] for ev in events]
        self.assertIn("output", types)
        self.assertEqual(types[-1], "exit")
        # Output arrived in more than one event, i.e. it was streamed, not dumped at the end.
        self.assertGreaterEqual(types.count("output"), 2)
        streamed = "".join(c["text"] for ev in events if ev["type"] == "output" for c in ev["chunks"])
        self.assertIn("line 2", streamed)
        self.assertEqual(final["status"], "executed")
        self.assertIn("Exit code 0", final["output"])

    def test_cancel_stops_command_and_its_children(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr, ws = self._manager(tmp)
            beat = Path(tmp) / "beat.txt"
            child = (
                "import time,pathlib; p=pathlib.Path(r'" + str(beat) + "')\n"
                "while True: p.write_text(str(time.time())); time.sleep(0.1)"
            )
            script = Path(tmp) / "spawn.py"
            script.write_text(
                "import subprocess, sys, time\n"
                f"subprocess.Popen([sys.executable, '-c', {child!r}])\n"
                "print('spawned', flush=True)\n"
                "time.sleep(60)\n",
                encoding="utf-8",
            )
            act = mgr.propose_action(
                conversation_id="c1",
                workspace_root=ws,
                tool_name="run_command",
                args={"command": f'{PY} "{script}"'},
            )

            async def scenario() -> dict:
                approve = asyncio.create_task(mgr.approve_action(act["id"]))
                await _wait_for_run(act["id"])
                deadline = time.monotonic() + 15
                while not beat.exists():
                    self.assertLess(time.monotonic(), deadline, "grandchild never started")
                    await asyncio.sleep(0.05)
                mgr.cancel_action(act["id"])
                return await asyncio.wait_for(approve, timeout=20)

            started = time.monotonic()
            final = asyncio.run(scenario())
            self.assertLess(time.monotonic() - started, 30)
            self.assertEqual(final["status"], "cancelled")
            self.assertIn("spawned", final["output"])

            # The grandchild was killed with the tree: its heartbeat stops changing.
            time.sleep(0.5)
            first = beat.read_text(encoding="utf-8")
            time.sleep(0.8)
            self.assertEqual(first, beat.read_text(encoding="utf-8"))

            with self.assertRaises(ValueError):
                mgr.cancel_action(act["id"])

    def test_stream_for_finished_action_returns_final_record(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr, ws = self._manager(tmp)
            act = mgr.propose_action(
                conversation_id="c1", workspace_root=ws, tool_name="run_command", args={"command": "echo hi"}
            )
            mgr.reject_action(act["id"])

            async def collect() -> list[dict]:
                return [ev async for ev in stream_action_output(act["id"], mgr.get_action)]

            events = asyncio.run(collect())
        self.assertEqual(events[0]["type"], "final")
        self.assertEqual(events[0]["action"]["status"], "rejected")


class ComputerTerminalCancelTests(unittest.TestCase):
    def test_run_terminal_cancel_raises_with_partial_output(self) -> None:
        cmd = f'& {PY} -c "import time; print(\'TERM_START\', flush=True); time.sleep(60)"'
        if sys.platform != "win32":
            cmd = _py("import time; print('TERM_START', flush=True); time.sleep(60)")
        with tempfile.TemporaryDirectory() as tmp:
            import threading

            outcome: dict = {}

            def worker() -> None:
                try:
                    run_terminal_command(cmd, cwd=tmp, timeout_s=60, run_id="term-cancel-test")
                except CommandCancelledError as exc:
                    outcome["output"] = exc.output

            thread = threading.Thread(target=worker)
            thread.start()
            deadline = time.monotonic() + 20
            while True:
                run = get_run("term-cancel-test")
                if run is not None and "TERM_START" in "".join(t for _, t in run.read_since(0)[0]):
                    break
                self.assertLess(time.monotonic(), deadline, "terminal command never produced output")
                time.sleep(0.05)
            run.cancel()
            thread.join(timeout=20)
            self.assertFalse(thread.is_alive())
        self.assertIn("TERM_START", outcome.get("output", ""))

    def test_computer_manager_records_cancelled_status(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            mgr = ComputerUseManager(
                state_path=root / ".smartcore" / "computer_actions.json",
                media_root=root / ".smartcore" / "media",
            )
            cmd = f'& {PY} -c "import time; time.sleep(60)"' if sys.platform == "win32" else _py(
                "import time; time.sleep(60)"
            )
            act = mgr.propose_action(
                conversation_id="conv1",
                tool_name="run_terminal",
                args={"command": cmd, "cwd": tmp, "timeout_s": 60},
            )

            async def scenario() -> dict:
                approve = asyncio.create_task(mgr.approve_action(act["id"]))
                await _wait_for_run(act["id"])
                mgr.cancel_action(act["id"])
                return await asyncio.wait_for(approve, timeout=20)

            final = asyncio.run(scenario())
        self.assertEqual(final["status"], "cancelled")


class CommandRouteTests(unittest.TestCase):
    def setUp(self) -> None:
        if importlib.util.find_spec("fastapi") is None:
            self.skipTest("FastAPI is not installed in the validation-only environment")

    def test_output_and_cancel_endpoints(self) -> None:
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from studio_workspace_routes import create_workspace_router

        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp) / "proj"
            ws.mkdir()
            mgr = WorkspaceManager(Path(tmp) / "workspaces.json")
            app = FastAPI()
            app.include_router(create_workspace_router(mgr))
            client = TestClient(app)

            act = mgr.propose_action(
                conversation_id="c1", workspace_root=ws.resolve(), tool_name="run_command", args={"command": "echo hi"}
            )
            # Not running yet: cancel is refused instead of silently succeeding.
            self.assertEqual(client.post(f"/api/workspace/actions/{act['id']}/cancel").status_code, 409)
            self.assertEqual(client.get("/api/workspace/actions/missing/output").status_code, 404)

            approved = client.post(f"/api/workspace/actions/{act['id']}/approve").json()
            self.assertEqual(approved["status"], "executed")
            self.assertIn("hi", approved["output"])

            res = client.get(f"/api/workspace/actions/{act['id']}/output")
            self.assertEqual(res.status_code, 200)
            events = [json.loads(line[5:]) for line in res.text.splitlines() if line.startswith("data:")]
            self.assertEqual(events[0]["type"], "final")
            self.assertEqual(events[0]["action"]["status"], "executed")


if __name__ == "__main__":
    unittest.main()
