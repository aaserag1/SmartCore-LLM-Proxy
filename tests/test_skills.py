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

from skills import (  # noqa: E402
    BUILTIN_SKILLS_DIR,
    SkillRegistry,
    parse_invocation,
    render_skill_prompt,
)
from workspace_agent import WorkspaceManager, run_workspace_chat_turn  # noqa: E402

BUILTIN_NAMES = {"fix-tests", "review", "commit", "translate", "summarize"}


def _write_skill(folder: Path, name: str, description: str, body: str, extra: str = "") -> None:
    (folder / name).mkdir(parents=True, exist_ok=True)
    (folder / name / "SKILL.md").write_text(
        f"---\nname: {name}\ndescription: {description}\n{extra}---\n\n{body}\n", encoding="utf-8"
    )


class SkillRegistryTests(unittest.TestCase):
    def test_builtin_skills_load_cleanly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            listing = SkillRegistry(Path(tmp)).list_summaries()
        self.assertEqual(listing["errors"], [])
        names = {item["name"] for item in listing["skills"]}
        self.assertTrue(BUILTIN_NAMES <= names)
        by_name = {item["name"]: item for item in listing["skills"]}
        self.assertEqual(by_name["fix-tests"]["mode"], "workspace")
        self.assertEqual(by_name["translate"]["mode"], "chat")
        self.assertTrue(by_name["review"]["title_ar"])
        self.assertFalse(by_name["review"]["editable"])

    def test_precedence_project_over_user_over_builtin(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data, builtin, ws = Path(tmp) / "data", Path(tmp) / "builtin", Path(tmp) / "ws"
            _write_skill(builtin, "demo", "builtin one", "BUILTIN BODY")
            registry = SkillRegistry(data, builtin_dir=builtin)
            self.assertEqual(registry.get("demo").body, "BUILTIN BODY")

            registry.save_user_skill("demo", description="user one", body="USER BODY")
            self.assertEqual(registry.get("demo").source, "user")

            _write_skill(ws / ".smartcore" / "skills", "demo", "project one", "PROJECT BODY")
            self.assertEqual(registry.get("demo", ws).source, "project")
            self.assertEqual(registry.get("demo").source, "user")  # no workspace -> no project skills

    def test_enable_disable_and_catalog(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            registry = SkillRegistry(Path(tmp))
            self.assertIn("review", {c["name"] for c in registry.catalog()})
            registry.set_enabled("review", False)
            self.assertNotIn("review", {c["name"] for c in registry.catalog()})
            self.assertIsNone(registry.get("review", enabled_only=True))
            self.assertIsNotNone(registry.get("review"))
            registry.set_enabled("review", True)
            self.assertIsNotNone(registry.get("review", enabled_only=True))

    def test_user_skill_crud_and_validation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            registry = SkillRegistry(Path(tmp), builtin_dir=Path(tmp) / "none")
            for bad in ("Bad Name", "pc", "", "x" * 60):
                with self.assertRaises(ValueError):
                    registry.save_user_skill(bad, description="d", body="b")
            with self.assertRaises(ValueError):
                registry.save_user_skill("ok", description="d", body="b", mode="space")

            skill = registry.save_user_skill(
                "arabic-notes",
                description="Take notes",
                body="اكتب ملاحظات مرتبة.",
                mode="chat",
                allow_mutations=False,
                title_ar="ملاحظات",
                description_ar="يكتب ملاحظات",
            )
            self.assertEqual(skill.body, "اكتب ملاحظات مرتبة.")
            self.assertIs(skill.allow_mutations, False)
            self.assertEqual(registry.get("arabic-notes").title_ar, "ملاحظات")

            registry.delete_user_skill("arabic-notes")
            self.assertIsNone(registry.get("arabic-notes"))
            with self.assertRaises(ValueError):
                registry.delete_user_skill("arabic-notes")

    def test_invalid_skill_file_is_reported_not_fatal(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            builtin = Path(tmp) / "builtin"
            (builtin / "broken").mkdir(parents=True)
            (builtin / "broken" / "SKILL.md").write_text("no frontmatter here", encoding="utf-8")
            _write_skill(builtin, "fine", "works", "BODY")
            listing = SkillRegistry(Path(tmp) / "data", builtin_dir=builtin).list_summaries()
        self.assertEqual([s["name"] for s in listing["skills"]], ["fine"])
        self.assertEqual(len(listing["errors"]), 1)

    def test_parse_invocation(self) -> None:
        self.assertEqual(parse_invocation("/fix-tests"), ("fix-tests", ""))
        self.assertEqual(parse_invocation("/translate  to French: hi\nthere"), ("translate", "to French: hi\nthere"))
        self.assertIsNone(parse_invocation("/pc open notepad"))
        self.assertIsNone(parse_invocation("/usr/bin/python"))
        self.assertIsNone(parse_invocation("please /review"))


async def _collect(gen: Any) -> list[dict[str, Any]]:
    return [event async for event in gen]


class WorkspaceUseSkillTests(unittest.TestCase):
    def test_agent_can_load_a_skill_with_use_skill(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ws = Path(tmp) / "proj"
            ws.mkdir()
            (ws / "a.txt").write_text("hello", encoding="utf-8")
            registry = SkillRegistry(Path(tmp) / "data")
            seen: list[list[dict[str, Any]]] = []
            replies = iter([
                '```json\n{"tool": "use_skill", "name": "review"}\n```',
                '```json\n{"tool": "done", "answer": "reviewed"}\n```',
            ])

            async def runner(messages: list[dict[str, Any]]):
                seen.append([dict(m) for m in messages])
                yield {"type": "done", "content": next(replies)}

            events = asyncio.run(_collect(run_workspace_chat_turn(
                workspace_manager=WorkspaceManager(Path(tmp) / "ws.json"),
                workspace_root=ws.resolve(),
                conversation_id="c1",
                history=[{"role": "user", "content": "check my changes"}],
                allow_mutations=True,
                llm_runner=runner,
                skill_registry=registry,
            )))

        self.assertIn("use_skill", seen[0][0]["content"])  # catalog advertised in the system prompt
        self.assertIn("- review:", seen[0][0]["content"])
        self.assertIn('<skill name="review">', seen[1][-1]["content"])
        done = [e for e in events if e["type"] == "done"][0]
        self.assertEqual(done["content"], "reviewed")
        self.assertEqual(done["meta"]["tool_trace"][0]["tool"], "use_skill")


class _Gateway:
    def status(self) -> dict[str, Any]:
        return {"status": "stopped", "host": "127.0.0.1", "port": 4000}


class ChatRouteSkillTests(unittest.TestCase):
    def setUp(self) -> None:
        if importlib.util.find_spec("fastapi") is None:
            self.skipTest("FastAPI is not installed in the validation-only environment")

    def _client(self, tmp: Path) -> tuple[Any, Any, list[list[dict[str, Any]]]]:
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from chat_engine import ChatStore
        from studio_chat_routes import create_chat_router

        calls: list[list[dict[str, Any]]] = []

        async def fake_route(*, messages: list[dict[str, Any]], **_: Any):
            calls.append([dict(m) for m in messages])
            yield {"type": "meta", "model_used": "fake", "provider": "fake", "key_label": "k", "is_fallback": False}
            yield {
                "type": "done", "content": "ok", "model_used": "fake", "provider": "fake", "key_label": "k",
                "is_fallback": False, "latency_ms": 1.0, "total_tokens": 0,
            }

        store = ChatStore(tmp / "chat.db")
        app = FastAPI()
        app.include_router(create_chat_router(
            store,
            gateway=_Gateway(),
            browser_manager=None,
            media_store=None,
            computer_manager=None,
            workspace_manager=WorkspaceManager(tmp / "ws.json"),
            cfg_path=tmp / "config.yaml",
            env_file=tmp / ".env",
            media_root=tmp / "media",
            _route_chat_turn=fake_route,
            skill_registry=SkillRegistry(tmp / "data"),
        ))
        return TestClient(app), store, calls

    def test_slash_skill_expands_and_is_replayed_in_history(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            client, store, calls = self._client(Path(tmp))
            conv = store.create_conversation(title="t", model="fake")
            res = client.post(f"/api/chats/{conv['id']}/messages", json={"content": "/translate hello", "stream": False})
            self.assertEqual(res.status_code, 200, res.text)
            prompt = calls[0][-1]["content"]
            self.assertIn('<skill name="translate">', prompt)
            self.assertIn("User arguments: hello", prompt)
            self.assertEqual(res.json()["user_message"]["meta"]["skill"], "translate")
            self.assertEqual(res.json()["assistant_message"]["meta"]["skill"], "translate")

            client.post(f"/api/chats/{conv['id']}/messages", json={"content": "thanks", "stream": False})
            replayed = [m["content"] for m in calls[1] if m["role"] == "user"]
            self.assertIn('<skill name="translate">', replayed[0])  # stored "/translate hello" is re-expanded
            self.assertEqual(replayed[-1], "thanks")

    def test_unknown_slash_text_and_workspace_skill_guard(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            client, store, calls = self._client(Path(tmp))
            conv = store.create_conversation(title="t", model="fake")
            res = client.post(f"/api/chats/{conv['id']}/messages", json={"content": "/not-a-skill hi", "stream": False})
            self.assertEqual(res.status_code, 200)
            self.assertEqual(calls[0][-1]["content"], "/not-a-skill hi")

            res = client.post(f"/api/chats/{conv['id']}/messages", json={"content": "/fix-tests", "stream": False})
            self.assertEqual(res.status_code, 400)
            self.assertIn("folder", res.json()["detail"])

    def test_skills_api_crud(self) -> None:
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from studio_skills_routes import create_skills_router

        with tempfile.TemporaryDirectory() as tmp:
            app = FastAPI()
            app.include_router(create_skills_router(SkillRegistry(Path(tmp))))
            client = TestClient(app)
            names = {s["name"] for s in client.get("/api/skills").json()["skills"]}
            self.assertTrue(BUILTIN_NAMES <= names)

            saved = client.put("/api/skills/my-skill", json={"description": "Mine", "body": "Do it.", "mode": "chat"})
            self.assertEqual(saved.status_code, 200, saved.text)
            self.assertTrue(saved.json()["editable"])
            self.assertEqual(client.get("/api/skills/my-skill").json()["body"], "Do it.")
            self.assertEqual(client.put("/api/skills/pc", json={"description": "x", "body": "y"}).status_code, 400)

            client.post("/api/skills/my-skill/enabled", json={"enabled": False})
            listed = {s["name"]: s for s in client.get("/api/skills").json()["skills"]}
            self.assertFalse(listed["my-skill"]["enabled"])

            self.assertEqual(client.delete("/api/skills/review").status_code, 400)  # builtin is read-only
            self.assertEqual(client.delete("/api/skills/my-skill").status_code, 200)
            self.assertEqual(client.get("/api/skills/my-skill").status_code, 404)


class RenderTests(unittest.TestCase):
    def test_render_prompt_contains_body_and_arguments(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            skill = SkillRegistry(Path(tmp)).get("summarize")
        assert skill is not None
        text = render_skill_prompt(skill, "")
        self.assertIn("no extra arguments", text)
        self.assertTrue(BUILTIN_SKILLS_DIR.is_dir())
        json.dumps(skill.summary(enabled=True))  # summary is JSON-serialisable


if __name__ == "__main__":
    unittest.main()
