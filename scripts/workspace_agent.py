#!/usr/bin/env python3
"""Sandboxed local Workspace Folder explorer, search, approval queue, and chat agent."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import difflib
import json
import os
from pathlib import Path
import re
import sys
from typing import Any, AsyncIterator, Callable
import uuid

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from command_runner import cancel_run, run_command_blocking  # noqa: E402
from skills import SkillRegistry, skills_catalog_prompt, use_skill_observation  # noqa: E402
from mcp_agent import McpTurnContext, mcp_observation_message, run_mcp_decision  # noqa: E402
from agent_protocol import (  # noqa: E402
    TOOL_JSON_FORMAT_RULE, ChatInputMessage, WORKSPACE_EDIT_TOOLS, WORKSPACE_READ_TOOLS, describe_tools,
    parse_tool_json,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
WORKSPACE_COMMAND_TIMEOUT_S = 900

IGNORED_DIRS = {
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    "dist",
    "build",
    "release",
    ".smartcore",
    ".next",
    "target",
}

SENSITIVE_DIR_NAMES = {
    ".git",
    ".smartcore",
    ".ssh",
    ".gnupg",
    ".aws",
    ".azure",
    ".kube",
}

SENSITIVE_BASENAMES = {
    ".env",
    ".env.local",
    ".env.production",
    ".env.development",
    "id_rsa",
    "id_ed25519",
    ".npmrc",
    ".pypirc",
}

SENSITIVE_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".keystore")


def get_workspace_state_path(project_root: Path | None = None) -> Path:
    data_dir = os.environ.get("SMARTCORE_DATA_DIR", "").strip()
    root = project_root or (Path(data_dir) if data_dir else PROJECT_ROOT)
    return root / ".smartcore" / "workspaces.json"


def is_sensitive_file(path: Path) -> bool:
    name = path.name.lower()
    if name in SENSITIVE_BASENAMES or (name.startswith(".env.") and name != ".env.example"):
        return True
    return any(name.endswith(suffix) for suffix in SENSITIVE_SUFFIXES)


def validate_workspace_root(raw_path: str) -> Path:
    """Resolve and validate a user-chosen local workspace directory safely."""
    cleaned = raw_path.strip()
    if not cleaned or "\x00" in cleaned:
        raise ValueError("Workspace folder path cannot be empty.")

    candidate = Path(cleaned).expanduser().resolve()
    if not candidate.exists() or not candidate.is_dir():
        raise ValueError(f"Folder does not exist: {candidate}")

    # Block filesystem roots (e.g. '/', 'C:\\') and Windows OS directories
    if candidate.parent == candidate:
        raise ValueError("Refusing to mount the entire filesystem/drive root as a workspace.")
    lowered = str(candidate).lower().rstrip("\\/")
    win_root = os.environ.get("SystemRoot", "").strip().lower().rstrip("\\/")
    blocked_roots = {
        "c:\\windows",
        "c:\\program files",
        "c:\\program files (x86)",
        "/etc",
        "/usr",
        "/bin",
        "/system",
    }
    if win_root:
        blocked_roots.add(win_root)
    if lowered in blocked_roots or any(
        lowered.startswith(f"{blocked}\\") or lowered.startswith(f"{blocked}/")
        for blocked in blocked_roots
    ):
        raise ValueError(f"System directory cannot be used as a chat workspace: {candidate}")

    return candidate


def resolve_workspace_path(root: Path, rel_path: str, *, allow_sensitive: bool = False) -> Path:
    """Resolve a relative path strictly within workspace root."""
    cleaned = rel_path.strip()
    if not cleaned or "\x00" in cleaned:
        raise ValueError("File path cannot be empty.")

    target_rel = Path(cleaned)
    if target_rel.is_absolute():
        resolved = target_rel.resolve()
    else:
        resolved = (root / target_rel).resolve()

    if not resolved.is_relative_to(root):
        raise ValueError(f"Path traversal outside workspace blocked: {rel_path!r}")

    if not allow_sensitive:
        rel_parts = [part.lower() for part in resolved.relative_to(root).parts]
        if any(part in SENSITIVE_DIR_NAMES for part in rel_parts):
            raise ValueError(f"Access to protected internal directory in {rel_path!r} is blocked.")
        if is_sensitive_file(resolved):
            raise ValueError(f"Access to sensitive secret/key file {resolved.name!r} is protected.")

    return resolved


def list_workspace_tree(
    root: Path,
    *,
    subpath: str = ".",
    max_entries: int = 250,
    max_depth: int = 5,
) -> dict[str, Any]:
    """List workspace directories and files while pruning build/secret folders."""
    start_dir = root if subpath.strip() in ("", ".") else resolve_workspace_path(root, subpath)
    if not start_dir.is_dir():
        raise ValueError(f"Directory not found: {subpath}")

    entries: list[dict[str, Any]] = []
    truncated = False

    def _walk(current: Path, depth: int) -> None:
        nonlocal truncated
        if depth > max_depth or len(entries) >= max_entries:
            truncated = len(entries) >= max_entries
            return

        try:
            children = sorted(
                current.iterdir(),
                key=lambda p: (not p.is_dir(), p.name.lower()),
            )
        except OSError:
            return

        for child in children:
            if len(entries) >= max_entries:
                truncated = True
                return
            if (
                child.name in IGNORED_DIRS
                or child.name in SENSITIVE_DIR_NAMES
                or is_sensitive_file(child)
            ):
                continue
            rel = child.relative_to(root).as_posix()
            is_dir = child.is_dir()
            size = 0
            if not is_dir:
                try:
                    size = child.stat().st_size
                except OSError:
                    size = 0
            entries.append(
                {
                    "path": rel,
                    "name": child.name,
                    "kind": "dir" if is_dir else "file",
                    "size": size,
                    "depth": depth,
                }
            )
            if is_dir and depth < max_depth:
                _walk(child, depth + 1)

    _walk(start_dir, 0)
    return {
        "root": str(root),
        "name": root.name,
        "entries": entries,
        "truncated": truncated,
    }


def read_workspace_file(
    root: Path,
    rel_path: str,
    *,
    start_line: int = 1,
    end_line: int = 220,
    max_chars: int = 14000,
) -> dict[str, Any]:
    """Read a bounded slice of a workspace text file."""
    target = resolve_workspace_path(root, rel_path)
    if not target.is_file():
        raise ValueError(f"File not found: {rel_path}")

    raw_bytes = target.read_bytes()
    if b"\x00" in raw_bytes[:2048]:
        raise ValueError(f"Binary file cannot be read as text: {rel_path}")

    text = raw_bytes.decode("utf-8", errors="replace")
    lines = text.splitlines()
    total_lines = len(lines)
    s_line = max(1, int(start_line))
    e_line = max(s_line, min(total_lines, int(end_line))) if total_lines > 0 else 0
    slice_lines = lines[s_line - 1 : e_line] if total_lines > 0 else []
    rendered = "\n".join(
        f"{idx}: {line}" for idx, line in enumerate(slice_lines, start=s_line)
    )
    truncated = False
    if len(rendered) > max_chars:
        rendered = rendered[:max_chars] + "\n... [truncated]"
        truncated = True
    elif e_line < total_lines:
        truncated = True

    return {
        "path": target.relative_to(root).as_posix(),
        "total_lines": total_lines,
        "start_line": s_line,
        "end_line": e_line,
        "content": rendered,
        "truncated": truncated,
    }


def search_workspace_text(
    root: Path,
    query: str,
    *,
    max_matches: int = 35,
) -> dict[str, Any]:
    """Case-insensitive substring search across text files inside workspace root."""
    needle = query.strip()
    if not needle:
        raise ValueError("Search query cannot be empty.")
    lower_needle = needle.lower()
    matches: list[dict[str, Any]] = []

    def _scan(current: Path, depth: int) -> None:
        if depth > 6 or len(matches) >= max_matches:
            return
        try:
            children = sorted(current.iterdir(), key=lambda p: p.name.lower())
        except OSError:
            return
        for child in children:
            if len(matches) >= max_matches:
                return
            if (
                child.name in IGNORED_DIRS
                or child.name in SENSITIVE_DIR_NAMES
                or is_sensitive_file(child)
            ):
                continue
            if child.is_dir():
                _scan(child, depth + 1)
                continue
            try:
                if child.stat().st_size > 512 * 1024:
                    continue
                raw = child.read_bytes()
            except OSError:
                continue
            if b"\x00" in raw[:1024]:
                continue
            rel = child.relative_to(root).as_posix()
            for line_no, line in enumerate(raw.decode("utf-8", errors="replace").splitlines(), start=1):
                if lower_needle in line.lower():
                    matches.append(
                        {
                            "path": rel,
                            "line": line_no,
                            "preview": line.strip()[:220],
                        }
                    )
                    if len(matches) >= max_matches:
                        return

    _scan(root, 0)
    return {"query": needle, "matches": matches}


def preview_file_write_diff(
    root: Path,
    rel_path: str,
    content: str,
) -> str:
    """Build a unified diff preview for creating or overwriting a workspace file."""
    target = resolve_workspace_path(root, rel_path)
    before = (
        target.read_text(encoding="utf-8", errors="replace").splitlines(keepends=True)
        if target.is_file()
        else []
    )
    after = content.splitlines(keepends=True)
    diff = list(
        difflib.unified_diff(
            before,
            after,
            fromfile=f"a/{rel_path}" if before else "/dev/null",
            tofile=f"b/{rel_path}",
            n=3,
        )
    )
    return ("".join(diff) or "(no textual changes)")[:8000]


def preview_file_edit_diff(
    root: Path,
    rel_path: str,
    target_text: str,
    replacement_text: str,
) -> tuple[str, str]:
    """Validate an edit replacement on a workspace file and return (updated_text, unified_diff)."""
    target = resolve_workspace_path(root, rel_path)
    if not target.is_file():
        raise ValueError(f"Cannot edit missing file: {rel_path}")
    # Decode bytes directly (no newline translation) and refuse lossy decoding,
    # so writing the result back preserves line endings and every other byte.
    try:
        original = target.read_bytes().decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError(f"{rel_path} is not valid UTF-8; refusing to edit it.") from exc
    if not target_text:
        raise ValueError("Edit 'target' text cannot be empty.")
    if target_text not in original and "\r\n" in original:
        # Models usually emit LF snippets; match them against CRLF files.
        crlf_target = target_text.replace("\r\n", "\n").replace("\n", "\r\n")
        if crlf_target in original:
            target_text = crlf_target
            replacement_text = replacement_text.replace("\r\n", "\n").replace("\n", "\r\n")
    if target_text not in original:
        raise ValueError(f"Target snippet not found in {rel_path}.")
    updated = original.replace(target_text, replacement_text, 1)
    diff = "".join(
        difflib.unified_diff(
            original.splitlines(keepends=True),
            updated.splitlines(keepends=True),
            fromfile=f"a/{rel_path}",
            tofile=f"b/{rel_path}",
            n=3,
        )
    )
    return updated, (diff or "(no diff)")[:8000]


class WorkspaceManager:
    """Manage recent workspaces and human-approved write/command proposals."""

    def __init__(self, state_path: Path | None = None) -> None:
        self.state_path = state_path or get_workspace_state_path()
        self._recent_folders: list[str] = []
        self._actions: dict[str, dict[str, Any]] = {}
        self._load_state()

    def _load_state(self) -> dict[str, Any]:
        default_state: dict[str, Any] = {"recent_folders": [], "actions": {}}
        if not self.state_path.is_file():
            return default_state
        try:
            data = json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return default_state
        if not isinstance(data, dict):
            return default_state
        actions = data.get("actions")
        if isinstance(actions, dict):
            self._actions = dict(actions)
        self._recent_folders = [
            str(p) for p in (data.get("recent_folders") or []) if str(p).strip()
        ]
        return {
            "recent_folders": list(self._recent_folders),
            "actions": self._actions,
        }

    def _save_state(self, recent: list[str] | None = None) -> None:
        if recent is not None:
            self._recent_folders = list(recent)[:10]
        trimmed_actions = dict(list(self._actions.items())[-60:])
        self._actions = trimmed_actions
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        self.state_path.write_text(
            json.dumps(
                {
                    "recent_folders": self._recent_folders[:10],
                    "actions": trimmed_actions,
                },
                indent=2,
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )

    def recent_folders(self) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        for raw in self._recent_folders:
            p = Path(raw)
            items.append({"path": raw, "name": p.name or raw, "exists": p.is_dir()})
        return items

    def register_folder(self, raw_path: str) -> dict[str, Any]:
        root = validate_workspace_root(raw_path)
        current = [
            f
            for f in self._recent_folders
            if os.path.normcase(f) != os.path.normcase(str(root))
        ]
        updated = [str(root), *current][:10]
        self._save_state(updated)
        tree = list_workspace_tree(root)
        return {**tree, "recent_folders": self.recent_folders()}

    def list_actions(self, *, conversation_id: str | None = None) -> list[dict[str, Any]]:
        items = list(self._actions.values())
        if conversation_id:
            items = [a for a in items if a.get("conversation_id") == conversation_id]
        return list(reversed(items))

    def get_action(self, action_id: str) -> dict[str, Any] | None:
        action = self._actions.get(action_id)
        return dict(action) if action is not None else None

    def propose_action(
        self,
        *,
        conversation_id: str,
        workspace_root: Path,
        tool_name: str,
        args: dict[str, Any],
        reason: str = "",
    ) -> dict[str, Any]:
        action_id = uuid.uuid4().hex[:12]
        now = datetime.now(timezone.utc).isoformat()
        preview = ""

        if tool_name == "write_file":
            rel_path = str(args.get("path") or "").strip()
            content = str(args.get("content") or "")
            preview = preview_file_write_diff(workspace_root, rel_path, content)
        elif tool_name == "edit_file":
            rel_path = str(args.get("path") or "").strip()
            target_text = str(args.get("target") or "")
            replacement = str(args.get("replacement") or "")
            _, preview = preview_file_edit_diff(
                workspace_root, rel_path, target_text, replacement
            )
        elif tool_name == "run_command":
            cmd = str(args.get("command") or "").strip()
            if not cmd:
                raise ValueError("Command cannot be empty.")
            preview = f"$ {cmd}\n# cwd: {workspace_root}"
        else:
            raise ValueError(f"Unsupported mutating workspace tool: {tool_name!r}")

        action = {
            "id": action_id,
            "conversation_id": conversation_id,
            "workspace_root": str(workspace_root),
            "tool": tool_name,
            "args": args,
            "reason": reason,
            "preview": preview,
            "status": "pending",
            "output": "",
            "error": "",
            "created_at": now,
            "updated_at": now,
        }
        self._actions[action_id] = action
        self._save_state()
        return action

    async def approve_action(self, action_id: str) -> dict[str, Any]:
        action = self._actions.get(action_id)
        if action is None:
            raise ValueError(f"Workspace action {action_id!r} not found.")
        if action["status"] != "pending":
            raise ValueError(f"Workspace action is already {action['status']}.")
        # Claim the action before the first await so a concurrent approve of the
        # same id sees a non-pending status and cannot execute it a second time.
        action["status"] = "running"

        try:
            root = validate_workspace_root(str(action["workspace_root"]))
            tool_name = str(action["tool"])
            args = dict(action.get("args") or {})

            if tool_name == "write_file":
                rel_path = str(args.get("path") or "")
                content = str(args.get("content") or "")
                target = resolve_workspace_path(root, rel_path)
                target.parent.mkdir(parents=True, exist_ok=True)
                if target.is_file() and b"\r\n" in target.read_bytes()[:65536]:
                    # Keep the existing file's CRLF convention.
                    content = content.replace("\r\n", "\n").replace("\n", "\r\n")
                # Write bytes verbatim: text mode would translate newlines per-OS.
                target.write_bytes(content.encode("utf-8"))
                action["status"] = "executed"
                action["output"] = f"Wrote {len(content)} characters to {target.relative_to(root).as_posix()}."
            elif tool_name == "edit_file":
                rel_path = str(args.get("path") or "")
                updated, _ = preview_file_edit_diff(
                    root,
                    rel_path,
                    str(args.get("target") or ""),
                    str(args.get("replacement") or ""),
                )
                target = resolve_workspace_path(root, rel_path)
                target.write_bytes(updated.encode("utf-8"))
                action["status"] = "executed"
                action["output"] = f"Edited {target.relative_to(root).as_posix()} cleanly."
            elif tool_name == "run_command":
                cmd = str(args.get("command") or "").strip()
                # Streamed live to the UI via command_runner and cancellable, so
                # long builds/tests get a generous budget instead of 30 seconds.
                result = await asyncio.to_thread(
                    run_command_blocking,
                    cmd,
                    cwd=root,
                    shell=True,
                    timeout_s=WORKSPACE_COMMAND_TIMEOUT_S,
                    run_id=action_id,
                )
                out = result.combined()
                code = result.returncode
                if result.cancelled:
                    action["status"] = "cancelled"
                    action["output"] = f"Cancelled by user after {result.duration_s}s\n{out}".strip()
                    action["error"] = "Command was cancelled by the user."
                elif result.timed_out:
                    action["status"] = "failed"
                    action["output"] = f"Timed out after {round(result.duration_s)}s\n{out}".strip()
                    action["error"] = f"Command timed out after {WORKSPACE_COMMAND_TIMEOUT_S} seconds."
                else:
                    action["status"] = "executed" if code == 0 else "failed"
                    action["output"] = f"Exit code {code}\n{out}".strip()
                    if code != 0:
                        action["error"] = f"Command exited with code {code}."
            else:
                raise ValueError(f"Unknown action tool {tool_name!r}")
        except Exception as exc:
            action["status"] = "failed"
            action["error"] = str(exc)

        action["updated_at"] = datetime.now(timezone.utc).isoformat()
        self._save_state()
        return dict(action)

    def cancel_action(self, action_id: str) -> dict[str, Any]:
        """Stop a running approved command; approve_action records the final state."""
        action = self._actions.get(action_id)
        if action is None:
            raise ValueError(f"Workspace action {action_id!r} not found.")
        if action["status"] != "running" or not cancel_run(action_id):
            raise ValueError(f"Workspace action is not a running command (status: {action['status']}).")
        return {**action, "cancel_requested": True}

    def reject_action(self, action_id: str) -> dict[str, Any]:
        action = self._actions.get(action_id)
        if action is None:
            raise ValueError(f"Workspace action {action_id!r} not found.")
        if action["status"] != "pending":
            raise ValueError(f"Workspace action is already {action['status']}.")
        action["status"] = "rejected"
        action["updated_at"] = datetime.now(timezone.utc).isoformat()
        self._save_state()
        return dict(action)


def _parse_workspace_tool_json(raw_text: str) -> dict[str, Any]:
    return parse_tool_json(
        raw_text, allowed=(*WORKSPACE_READ_TOOLS, *WORKSPACE_EDIT_TOOLS, "run_command", "use_skill", "mcp", "done")
    )


def _extract_mentioned_files(root: Path, prompt_text: str) -> list[dict[str, Any]]:
    mentions = re.findall(r"@([A-Za-z0-9_.\-/\\]+)", prompt_text)
    loaded: list[dict[str, Any]] = []
    seen: set[str] = set()
    for rel in mentions[:4]:
        if rel in seen:
            continue
        seen.add(rel)
        try:
            loaded.append(read_workspace_file(root, rel, start_line=1, end_line=160, max_chars=5000))
        except Exception:
            continue
    return loaded


async def run_workspace_chat_turn(
    *,
    workspace_manager: WorkspaceManager,
    workspace_root: Path,
    conversation_id: str,
    history: list[dict[str, str]],
    allow_mutations: bool,
    llm_runner: Callable[[list[ChatInputMessage]], AsyncIterator[dict[str, Any]]],
    max_steps: int = 12,
    skill_registry: SkillRegistry | None = None,
    mcp: McpTurnContext | None = None,
) -> AsyncIterator[dict[str, Any]]:
    """Run a bounded read/search workspace tool loop, pausing for approval on edits/commands."""
    tree_snapshot = list_workspace_tree(workspace_root, max_entries=120, max_depth=3)
    user_latest = history[-1]["content"] if history else ""
    mentioned = _extract_mentioned_files(workspace_root, user_latest)

    skill_catalog = skill_registry.catalog(workspace_root) if skill_registry else []
    tools_desc = "Available read tools:\n" + describe_tools(
        *WORKSPACE_READ_TOOLS, *(("use_skill",) if skill_catalog else ())
    )
    if allow_mutations:
        tools_desc += (
            "\nMutating tools (each requires a separate approval):\n" + describe_tools(*WORKSPACE_EDIT_TOOLS, "run_command")
        )
    tools_desc += "\nFinal answer:\n" + describe_tools("done")

    system_prompt = (
        "You are SmartCore Local Workspace Agent attached strictly to a user-selected folder.\n"
        f"To call a tool or give the final answer, {TOOL_JSON_FORMAT_RULE}\n"
        "Never invent file contents or command output — read files first with `read_file` or `search_text`. "
        "Once you have enough context or after proposing a mutating action, return `done` or the mutating tool JSON.\n\n"
        + tools_desc
        + skills_catalog_prompt(skill_catalog)
        + (mcp.prompt() if mcp else "")
    )

    mentioned_block = (
        "\n\nExplicitly @mentioned file excerpts:\n"
        + json.dumps(mentioned, ensure_ascii=False)
        if mentioned
        else ""
    )

    context_messages: list[ChatInputMessage] = [
        {"role": "system", "content": system_prompt},
        *[dict(message) for message in history[:-1][-6:]],
        {
            "role": "user",
            "content": (
                f"User request:\n{user_latest}\n\n"
                f"Workspace root: {workspace_root}\n"
                f"Initial directory tree ({len(tree_snapshot['entries'])} entries):\n"
                + json.dumps(tree_snapshot["entries"][:80], ensure_ascii=False)
                + mentioned_block
            ),
        },
    ]

    tool_trace: list[dict[str, Any]] = []
    pending_actions: list[dict[str, Any]] = []
    last_meta: dict[str, Any] = {
        "model_used": "",
        "provider": "workspace_agent",
        "key_label": workspace_root.name,
        "is_fallback": False,
    }
    sent_meta = False

    for note in mcp.notes if mcp else ():
        entry = {"step": 0, "tool": "mcp", "summary": note}
        tool_trace.append(entry)
        yield {"type": "tool_log", **entry}

    for step in range(1, max_steps + 1):
        if step == max_steps and tool_trace:
            context_messages.append(
                {
                    "role": "user",
                    "content": "Final step reached: do NOT call another read tool. Either propose a mutating action (`edit_file`/`write_file`/`run_command`) or return `done` summarizing your findings now.",
                }
            )
        step_reply = ""
        step_error = ""
        async for ev in llm_runner(context_messages):
            if ev["type"] == "meta":
                last_meta = {
                    "model_used": str(ev.get("model_used") or ""),
                    "provider": str(ev.get("provider") or "workspace_agent"),
                    "key_label": str(ev.get("key_label") or workspace_root.name),
                    "is_fallback": bool(ev.get("is_fallback", False)),
                }
                if not sent_meta:
                    sent_meta = True
                    yield {"type": "meta", **last_meta}
            elif ev["type"] == "done":
                step_reply = str(ev.get("content") or "")
            elif ev["type"] == "error":
                step_error = str(ev.get("message") or "Model error.")

        if step_error:
            yield {"type": "error", "message": step_error}
            return

        decision = _parse_workspace_tool_json(step_reply)
        tool = str(decision.get("tool", "done")).strip().lower()

        if tool == "list_files":
            rel = str(decision.get("path") or ".")
            try:
                res = list_workspace_tree(workspace_root, subpath=rel, max_entries=160, max_depth=4)
                summary = f"Listed `{rel}` ({len(res['entries'])} entries)"
                obs_json = json.dumps(res["entries"][:100], ensure_ascii=False)
            except Exception as exc:
                summary = f"list_files `{rel}` error: {exc}"
                obs_json = json.dumps({"error": str(exc)})
            entry = {"step": step, "tool": "list_files", "summary": summary}
            tool_trace.append(entry)
            yield {"type": "tool_log", **entry}
            context_messages.append({"role": "assistant", "content": step_reply})
            context_messages.append({"role": "user", "content": f"Tool result (list_files):\n{obs_json}"})
            continue

        if tool == "search_text":
            q = str(decision.get("query") or "").strip()
            try:
                res = search_workspace_text(workspace_root, q, max_matches=30)
                summary = f"Searched `{q}` ({len(res['matches'])} matches)"
                obs_json = json.dumps(res["matches"], ensure_ascii=False)
            except Exception as exc:
                summary = f"search_text `{q}` error: {exc}"
                obs_json = json.dumps({"error": str(exc)})
            entry = {"step": step, "tool": "search_text", "summary": summary}
            tool_trace.append(entry)
            yield {"type": "tool_log", **entry}
            context_messages.append({"role": "assistant", "content": step_reply})
            context_messages.append({"role": "user", "content": f"Tool result (search_text):\n{obs_json}"})
            continue

        if tool == "use_skill" and skill_catalog:
            summary, observation = use_skill_observation(skill_registry, str(decision.get("name") or ""), workspace_root)
            entry = {"step": step, "tool": "use_skill", "summary": summary}
            tool_trace.append(entry)
            yield {"type": "tool_log", **entry}
            context_messages.append({"role": "assistant", "content": step_reply})
            context_messages.append({"role": "user", "content": f"Tool result (use_skill):\n{observation}"})
            continue

        if tool == "mcp":
            if mcp is None or not mcp.active:
                context_messages.append({"role": "assistant", "content": step_reply})
                context_messages.append({"role": "user", "content": "Tool error (mcp): no MCP servers are connected to this chat."})
                continue
            outcome = await run_mcp_decision(
                mcp, decision, conversation_id=conversation_id,
                allow_mutations=allow_mutations, workspace_root=str(workspace_root),
            )
            entry = {"step": step, "tool": "mcp", "summary": outcome.summary}
            tool_trace.append(entry)
            yield {"type": "tool_log", **entry}
            if outcome.kind == "pending" and outcome.action is not None:
                action = outcome.action
                pending_actions.append(action)
                yield {"type": "pending_action", "action": action}
                answer = (f"{action['reason']}\n\n" if action["reason"] else "") + (
                    f"Proposed MCP tool `{action['args']['server']} › {action['args']['name']}`. "
                    "Review the arguments below and click **Approve** to run it."
                )
                yield {"type": "delta", "content": answer}
                yield {
                    "type": "done",
                    "content": answer,
                    **last_meta,
                    "latency_ms": 0.0,
                    "total_tokens": 0,
                    "meta": {
                        "workspace_root": str(workspace_root),
                        "tool_trace": tool_trace,
                        "pending_actions": pending_actions,
                    },
                }
                return
            context_messages.append({"role": "assistant", "content": step_reply})
            context_messages.append(mcp_observation_message(outcome, decision))
            continue

        if tool == "read_file":
            rel = str(decision.get("path") or "")
            try:
                # Inside the try: model-supplied values like "ten" must not abort the stream.
                s_line = int(decision.get("start_line") or 1)
                e_line = int(decision.get("end_line") or 360)
                res = read_workspace_file(
                    workspace_root, rel, start_line=s_line, end_line=e_line, max_chars=16000
                )
                summary = f"Read `{res['path']}` (L{res['start_line']}-L{res['end_line']})"
                obs_json = json.dumps(res, ensure_ascii=False)
            except Exception as exc:
                summary = f"read_file `{rel}` error: {exc}"
                obs_json = json.dumps({"error": str(exc)})
            entry = {"step": step, "tool": "read_file", "summary": summary}
            tool_trace.append(entry)
            yield {"type": "tool_log", **entry}
            context_messages.append({"role": "assistant", "content": step_reply})
            context_messages.append({"role": "user", "content": f"Tool result (read_file):\n{obs_json}"})
            continue

        if tool in ("write_file", "edit_file", "run_command"):
            if not allow_mutations:
                msg = (
                    f"Model requested mutating tool `{tool}`, which is blocked because this chat is in Read-Only mode."
                )
                yield {"type": "delta", "content": msg}
                yield {
                    "type": "done",
                    "content": msg,
                    **last_meta,
                    "latency_ms": 0.0,
                    "total_tokens": 0,
                    "meta": {"workspace_root": str(workspace_root), "tool_trace": tool_trace, "pending_actions": []},
                }
                return

            try:
                action = workspace_manager.propose_action(
                    conversation_id=conversation_id,
                    workspace_root=workspace_root,
                    tool_name=tool,
                    args={k: v for k, v in decision.items() if k not in ("tool", "reason")},
                    reason=str(decision.get("reason") or ""),
                )
                pending_actions.append(action)
                entry = {
                    "step": step,
                    "tool": tool,
                    "summary": f"Proposed `{tool}` (awaiting user approval)",
                }
                tool_trace.append(entry)
                yield {"type": "tool_log", **entry}
                yield {"type": "pending_action", "action": action}
                answer = (
                    f"{action['reason']}\n\n" if action["reason"] else ""
                ) + f"Proposed `{tool}` inside `{workspace_root.name}`. Review the preview below and click **Approve** to execute."
                yield {"type": "delta", "content": answer}
                yield {
                    "type": "done",
                    "content": answer,
                    **last_meta,
                    "latency_ms": 0.0,
                    "total_tokens": 0,
                    "meta": {
                        "workspace_root": str(workspace_root),
                        "tool_trace": tool_trace,
                        "pending_actions": pending_actions,
                    },
                }
                return
            except Exception as exc:
                context_messages.append({"role": "assistant", "content": step_reply})
                context_messages.append(
                    {"role": "user", "content": f"Tool error ({tool}): {exc}. Adjust or answer."}
                )
                continue

        final_answer = str(decision.get("answer") or step_reply).strip()
        yield {"type": "delta", "content": final_answer}
        yield {
            "type": "done",
            "content": final_answer,
            **last_meta,
            "latency_ms": 0.0,
            "total_tokens": 0,
            "meta": {
                "workspace_root": str(workspace_root),
                "tool_trace": tool_trace,
                "pending_actions": pending_actions,
            },
        }
        return

    fallback_summary = (
        f"Completed {len(tool_trace)} workspace read steps in `{workspace_root.name}`."
    )
    yield {"type": "delta", "content": fallback_summary}
    yield {
        "type": "done",
        "content": fallback_summary,
        **last_meta,
        "latency_ms": 0.0,
        "total_tokens": 0,
        "meta": {
            "workspace_root": str(workspace_root),
            "tool_trace": tool_trace,
            "pending_actions": pending_actions,
        },
    }
