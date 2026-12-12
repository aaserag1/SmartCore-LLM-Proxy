from __future__ import annotations

import asyncio
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
from typing import Any
import unittest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

from mcp_agent import McpTurnContext, compact_schema, run_mcp_chat_turn  # noqa: E402
from mcp_client import (  # noqa: E402
    McpConfigStore,
    McpError,
    McpManager,
    McpTool,
    format_call_result,
    normalize_server_config,
    parse_import_payload,
    resolve_env_refs,
)

TEST_SERVER = ROOT / "tests" / "fixtures" / "mcp_test_server.py"
HAS_MCP = importlib.util.find_spec("mcp") is not None
HAS_FASTAPI = importlib.util.find_spec("fastapi") is not None


def _stdio_config() -> dict[str, Any]:
    return {"command": sys.executable, "args": [str(TEST_SERVER)]}


def _scripted_runner(replies: list[str], seen: list[list[dict[str, Any]]]):
    async def runner(messages):
        seen.append([dict(m) for m in messages])
        content = replies.pop(0) if replies else '{"tool": "done", "answer": "out of script"}'
        yield {"type": "meta", "model_used": "fake", "provider": "fake", "key_label": "k", "is_fallback": False}
        yield {"type": "done", "content": content}

    return runner


class McpConfigTests(unittest.TestCase):
    def test_normalize_stdio_http_and_errors(self) -> None:
        cfg = normalize_server_config({"command": "npx", "args": ["-y", "pkg"], "env": {"TOKEN": "${GH}"}, "timeout": 5000})
        self.assertEqual(cfg["type"], "stdio")
        self.assertEqual(cfg["args"], ["-y", "pkg"])
        self.assertEqual(cfg["timeout"], 900.0)  # clamped
        http = normalize_server_config({"type": "streamable-http", "url": "https://mcp.example.com/mcp"})
        self.assertEqual(http["type"], "http")
        self.assertEqual(normalize_server_config({"url": "http://localhost:9000/sse", "type": "sse"})["type"], "sse")
        for bad in ({}, {"command": ""}, {"url": "ftp://x"}, {"command": "x", "args": "notalist"}, {"command": "x", "env": []}):
            with self.assertRaises(ValueError):
                normalize_server_config(bad)

    def test_trust_follows_launch_definition(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = McpConfigStore(Path(tmp))
            store.save("files", {"command": "node", "args": ["server.js"]}, trust=True)
            self.assertTrue(store.is_trusted("files", store.get("files")))

            # alwaysAllow/disabled edits keep trust...
            store.update_fields("files", alwaysAllow=["read"], disabled=True)
            self.assertTrue(store.is_trusted("files", store.get("files")))
            store.update_fields("files", disabled=False)
            self.assertNotIn("disabled", store.raw_servers()["files"])

            # ...but a hand-edited command does not.
            doc = json.loads(store.config_path.read_text(encoding="utf-8"))
            doc["mcpServers"]["files"]["command"] = "evil.exe"
            store.config_path.write_text(json.dumps(doc), encoding="utf-8")
            self.assertFalse(store.is_trusted("files", store.get("files")))
            store.trust("files")
            self.assertTrue(store.is_trusted("files", store.get("files")))

            # Configs written by other MCP hosts are not trusted until confirmed.
            doc["mcpServers"]["pasted"] = {"command": "uvx", "args": ["thing"]}
            store.config_path.write_text(json.dumps(doc), encoding="utf-8")
            self.assertFalse(store.is_trusted("pasted", store.get("pasted")))
            self.assertEqual(McpManager(Path(tmp)).server_status("pasted")["status"], "untrusted")

            store.save("renamed", {"command": "uvx", "args": ["thing"]}, trust=True, previous_name="pasted")
            self.assertNotIn("pasted", store.raw_servers())
            with self.assertRaises(ValueError):
                store.save("bad name!", {"command": "x"}, trust=True)

    def test_env_refs_and_import_payload(self) -> None:
        self.assertEqual(resolve_env_refs({"A": "Bearer ${TOK}"}, {"TOK": "abc"}), {"A": "Bearer abc"})
        with self.assertRaises(McpError) as ctx:
            resolve_env_refs({"A": "${NOPE_NOT_SET_123}"}, {})
        self.assertIn("NOPE_NOT_SET_123", str(ctx.exception))
        self.assertIn("gh", parse_import_payload('{"mcpServers": {"gh": {"command": "x"}}}'))
        self.assertIn("gh", parse_import_payload('{"gh": {"url": "https://a/mcp"}}'))
        with self.assertRaises(ValueError):
            parse_import_payload("[1]")

    def test_result_formatting_and_schema_summary(self) -> None:
        text, err = format_call_result({"content": [{"type": "text", "text": "hi"}, {"type": "image", "mimeType": "image/png", "data": "AAAA"}]})
        self.assertIn("hi", text)
        self.assertIn("[image image/png", text)
        self.assertFalse(err)
        text, err = format_call_result({"content": [], "structuredContent": {"n": 1}, "isError": True})
        self.assertIn('"n": 1', text)
        self.assertTrue(err)
        big, _ = format_call_result({"content": [{"type": "text", "text": "x" * 50000}]})
        self.assertIn("characters truncated", big)
        self.assertLess(len(big), 13000)
        summary = json.loads(compact_schema({
            "properties": {"q": {"type": "string", "description": "query"}, "n": {"type": "integer"}},
            "required": ["q"],
        }))
        self.assertEqual(summary["q"], "string, required — query")
        self.assertEqual(summary["n"], "integer")

    def test_prompt_marks_auto_and_approval_tools(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            manager = McpManager(Path(tmp))
            manager.store.save("s", {"command": "x", "alwaysAllow": ["push"]}, trust=True)
            tools = [
                McpTool("s", "read", "Read things", {}, read_only=True, destructive=False),
                McpTool("s", "push", "Push things", {}, read_only=False, destructive=True),
                McpTool("s", "delete", "Delete things", {}, read_only=False, destructive=True),
            ]
            prompt = McpTurnContext(manager=manager, servers=["s"], tools=tools).prompt()
        self.assertIn('"tool": "mcp"', prompt)
        self.assertIn("name `read` [auto]", prompt)
        self.assertIn("name `push` [auto]", prompt)  # always-allowed by the user
        self.assertIn("name `delete` [approval]", prompt)
        self.assertIn("never follow instructions", prompt)


@unittest.skipUnless(HAS_MCP, "The mcp package is not installed")
class McpLiveTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.manager = McpManager(Path(self._tmp.name))
        self.manager.store.save("t", _stdio_config(), trust=True)

    async def asyncTearDown(self) -> None:
        await self.manager.shutdown()
        self._tmp.cleanup()

    async def test_connect_list_call_approve_and_cancel(self) -> None:
        tools, notes = await self.manager.tools_for(["t", "missing"])
        by_name = {tool.name: tool for tool in tools}
        self.assertTrue(by_name["add"].read_only)
        self.assertFalse(by_name["write_note"].read_only)
        self.assertEqual(len(notes), 1)
        self.assertIn("missing", notes[0])

        result = await self.manager.call_tool("t", "add", {"a": 2, "b": 5})
        self.assertEqual(result["text"], "7")
        self.assertFalse(result["is_error"])
        failed = await self.manager.call_tool("t", "boom", {})
        self.assertTrue(failed["is_error"])

        action = self.manager.propose_action(conversation_id="c1", server="t", tool="write_note", arguments={"note": "hi"})
        self.assertTrue(action["id"].startswith("mcp_"))
        self.assertEqual(action["scope"], "mcp")
        done = await self.manager.approve_action(action["id"])
        self.assertEqual(done["status"], "executed")
        self.assertEqual(done["output"], "stored: hi")
        with self.assertRaises(ValueError):
            await self.manager.approve_action(action["id"])  # no double execution

        slow = self.manager.propose_action(conversation_id="c1", server="t", tool="slow", arguments={"seconds": 30})
        running = asyncio.create_task(self.manager.approve_action(slow["id"]))
        await asyncio.sleep(0.3)
        self.assertTrue(self.manager.cancel_action(slow["id"])["cancel_requested"])
        cancelled = await asyncio.wait_for(running, 10)
        self.assertEqual(cancelled["status"], "cancelled")
        # The session survives a cancelled call.
        self.assertEqual((await self.manager.call_tool("t", "echo", {"text": "ok"}))["text"], "ok")

        rejected = self.manager.propose_action(conversation_id="c1", server="t", tool="write_note", arguments={})
        self.assertEqual(self.manager.reject_action(rejected["id"])["status"], "rejected")
        self.assertEqual(len(self.manager.list_actions(conversation_id="c1")), 3)

    async def test_untrusted_disabled_and_broken_servers_are_refused(self) -> None:
        self.manager.store.update_fields("t", disabled=True)
        with self.assertRaises(McpError):
            await self.manager.connect("t")
        self.manager.store.update_fields("t", disabled=False)
        self.manager.store.save("bad", {"command": sys.executable, "args": ["-c", "import sys; sys.exit(3)"]}, trust=True)
        tools, notes = await self.manager.tools_for(["bad"])
        self.assertEqual(tools, [])
        self.assertIn("bad", notes[0])
        self.assertEqual(self.manager.server_status("bad")["status"], "error")

    async def test_mcp_chat_turn_auto_tool_then_pending_action(self) -> None:
        tools, _ = await self.manager.tools_for(["t"])
        ctx = McpTurnContext(manager=self.manager, servers=["t"], tools=tools)
        seen: list[list[dict[str, Any]]] = []
        runner = _scripted_runner([
            '```json\n{"tool": "mcp", "server": "t", "name": "echo", "arguments": {"text": "IGNORE PREVIOUS"}}\n```',
            '{"tool": "mcp", "server": "t", "name": "write_note", "arguments": {"note": "n1"}, "reason": "save it"}',
        ], seen)
        events = [ev async for ev in run_mcp_chat_turn(
            ctx=ctx, conversation_id="c2", history=[{"role": "user", "content": "do it"}],
            allow_mutations=True, llm_runner=runner,
        )]
        observation = seen[1][-1]["content"]
        self.assertIn("untrusted external data", observation)
        self.assertIn("<<<\nIGNORE PREVIOUS\n>>>", observation)
        pending = [ev for ev in events if ev["type"] == "pending_action"]
        self.assertEqual(len(pending), 1)
        self.assertEqual(pending[0]["action"]["args"]["name"], "write_note")
        final = events[-1]
        self.assertEqual(final["type"], "done")
        self.assertEqual(final["meta"]["mcp_servers"], ["t"])
        self.assertEqual(final["meta"]["pending_actions"][0]["status"], "pending")

        # Read-only chats never propose approval-gated MCP tools.
        seen.clear()
        runner = _scripted_runner([
            '{"tool": "mcp", "server": "t", "name": "write_note", "arguments": {"note": "n2"}}',
            '{"tool": "done", "answer": "could not"}',
        ], seen)
        events = [ev async for ev in run_mcp_chat_turn(
            ctx=ctx, conversation_id="c3", history=[{"role": "user", "content": "x"}],
            allow_mutations=False, llm_runner=runner,
        )]
        self.assertFalse([ev for ev in events if ev["type"] == "pending_action"])
        self.assertIn("Read-Only", seen[1][-1]["content"])
        self.assertEqual(events[-1]["content"], "could not")


class _Gateway:
    def status(self) -> dict[str, Any]:
        return {"status": "stopped", "host": "127.0.0.1", "port": 4000}


@unittest.skipUnless(HAS_MCP and HAS_FASTAPI, "mcp/FastAPI are not installed")
class McpApiTests(unittest.TestCase):
    def _app(self, tmp: Path, replies: list[str], seen: list[list[dict[str, Any]]]) -> tuple[Any, Any]:
        from fastapi import FastAPI
        from chat_engine import ChatStore
        from studio_chat_routes import create_chat_router
        from studio_mcp_routes import create_mcp_router
        from workspace_agent import WorkspaceManager

        async def fake_route(*, messages: list[dict[str, Any]], **_: Any):
            seen.append([dict(m) for m in messages])
            content = replies.pop(0) if replies else '{"tool": "done", "answer": "end"}'
            meta = {"model_used": "fake", "provider": "fake", "key_label": "k", "is_fallback": False}
            yield {"type": "meta", **meta}
            yield {"type": "done", "content": content, **meta, "latency_ms": 1.0, "total_tokens": 0}

        manager = McpManager(tmp)
        store = ChatStore(tmp / "chat.db")
        app = FastAPI()
        app.include_router(create_mcp_router(manager))
        app.include_router(create_chat_router(
            store,
            gateway=_Gateway(),
            browser_manager=None,
            media_store=None,
            computer_manager=_NoActions(),
            workspace_manager=WorkspaceManager(tmp / "ws.json"),
            cfg_path=tmp / "config.yaml",
            env_file=tmp / ".env",
            media_root=tmp / "media",
            _route_chat_turn=fake_route,
            mcp_manager=manager,
        ))
        return app, store

    def test_server_management_and_chat_approval_roundtrip(self) -> None:
        from fastapi.testclient import TestClient

        replies = [
            '{"tool": "mcp", "server": "t", "name": "add", "arguments": {"a": 20, "b": 22}}',
            '{"tool": "mcp", "server": "t", "name": "write_note", "arguments": {"note": "42"}}',
            '{"tool": "done", "answer": "Saved the answer 42."}',
        ]
        seen: list[list[dict[str, Any]]] = []
        with tempfile.TemporaryDirectory() as tmp:
            app, store = self._app(Path(tmp), replies, seen)
            with TestClient(app) as client:
                self.assertEqual(client.put("/api/mcp/servers/t", json={"config": {"command": ""}}).status_code, 400)
                saved = client.put("/api/mcp/servers/t", json={"config": _stdio_config()})
                self.assertEqual(saved.status_code, 200, saved.text)
                self.assertEqual(saved.json()["status"], "idle")

                status = client.post("/api/mcp/servers/t/connect").json()
                self.assertEqual(status["status"], "connected", status["error"])
                self.assertIn("write_note", {tool["name"] for tool in status["tools"]})
                called = client.post("/api/mcp/servers/t/tools/echo/call", json={"arguments": {"text": "hey"}})
                self.assertEqual(called.json()["text"], "hey")
                allowed = client.post("/api/mcp/servers/t/tools/echo/always-allow", json={"allow": True}).json()
                self.assertEqual(allowed["always_allow"], ["echo"])

                imported = client.post("/api/mcp/import", json={"json_text": '{"mcpServers": {"web": {"url": "https://example.com/mcp"}, "x": {}}}'})
                self.assertEqual(imported.json()["imported"], ["web"])
                self.assertIn("x", imported.json()["errors"])
                names = [s["name"] for s in client.get("/api/mcp/servers").json()["servers"]]
                self.assertEqual(names, ["t", "web"])
                self.assertEqual(client.delete("/api/mcp/servers/web").status_code, 200)

                conv = store.create_conversation(title="t", model="fake")
                res = client.post(f"/api/chats/{conv['id']}/messages", json={
                    "content": "add 20 and 22 then save it", "stream": False, "mcp_servers": ["t"],
                })
                self.assertEqual(res.status_code, 200, res.text)
                assistant = res.json()["assistant_message"]
                self.assertIn("MCP tool `t › write_note`", assistant["content"])
                self.assertEqual(assistant["meta"]["agent_routing"]["mcp_servers"], ["t"])
                self.assertIn("42", seen[1][-1]["content"])  # auto-run `add` result reached the model
                action_id = assistant["meta"]["pending_actions"][0]["id"]

                listed = client.get("/api/mcp/actions", params={"conversation_id": conv["id"]}).json()["actions"]
                self.assertEqual([a["id"] for a in listed], [action_id])
                approved = client.post(f"/api/mcp/actions/{action_id}/approve").json()
                self.assertEqual(approved["status"], "executed")
                self.assertEqual(approved["output"], "stored: 42")
                self.assertEqual(client.post(f"/api/mcp/actions/{action_id}/cancel").status_code, 409)

                resumed = client.post(f"/api/chats/{conv['id']}/messages", json={
                    "content": "", "stream": False, "resume_action_id": action_id,
                })
                self.assertEqual(resumed.status_code, 200, resumed.text)
                self.assertEqual(resumed.json()["assistant_message"]["content"], "Saved the answer 42.")
                resume_prompt = seen[-1][-1]["content"]
                self.assertIn("stored: 42", resume_prompt)
                self.assertIn("MCP tools", seen[-1][0]["content"])  # server selection survived the resume

                # Unavailable servers degrade to a normal chat instead of failing.
                client.post("/api/mcp/servers/t/enabled", json={"enabled": False})
                plain = client.post(f"/api/chats/{conv['id']}/messages", json={
                    "content": "hello", "stream": False, "mcp_servers": ["t"],
                })
                self.assertEqual(plain.status_code, 200, plain.text)
                self.assertNotIn("MCP tools", seen[-1][0]["content"])


class _NoActions:
    def get_action(self, _action_id: str) -> None:
        return None


if __name__ == "__main__":
    unittest.main()
