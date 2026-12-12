"""Shared tool directives and multimodal message helpers for Studio agents."""

from __future__ import annotations

import json
from typing import Any

ChatInputMessage = dict[str, str | list[dict[str, Any]]]

TOOL_FIELDS: dict[str, dict[str, Any]] = {
    "get_system_info": {},
    "list_processes": {"limit": 25},
    "list_os_dir": {"path": "optional folder path"},
    "capture_screen": {},
    "list_files": {"path": "."},
    "search_text": {"query": "keyword"},
    "read_file": {"path": "relative/path", "start_line": 1, "end_line": 160},
    "write_file": {"path": "relative/path", "content": "full text", "reason": "why"},
    "edit_file": {"path": "relative/path", "target": "exact old snippet", "replacement": "new snippet", "reason": "why"},
    "run_command": {"command": "command to run", "reason": "why"},
    "run_terminal": {"command": "shell command", "cwd": "optional", "reason": "why"},
    "open_app": {"app": "application name", "path": "optional", "url": "optional https://...", "reason": "why"},
    "mouse_action": {"action": "click|double_click|right_click|move|scroll", "x": 500, "y": 300, "button": "left", "reason": "why"},
    "keyboard_action": {"text": "optional text", "keys": "optional key chord", "reason": "why"},
    "navigate": {"url": "https://...", "reason": "why"},
    "click": {"selector": "CSS selector", "reason": "why"},
    "fill": {"selector": "CSS selector", "value": "text", "submit": True, "reason": "why"},
    "use_skill": {"name": "skill-name"},
    "mcp": {"server": "server-name", "name": "tool-name", "arguments": {}, "reason": "why"},
    "done": {"answer": "clear final answer in the user's language"},
}

# Browser chat UIs (Gemini/ChatGPT/...) render bare JSON as Markdown, which can
# strip escaped quotes (\") and collapse indentation inside string payloads.
# A fenced block is rendered verbatim, so edit_file/write_file content survives.
TOOL_JSON_FORMAT_RULE = (
    "ALWAYS reply with exactly ONE valid JSON object wrapped in a ```json fenced code block, "
    "with NO text before or after the fence. Escape quotes and newlines inside JSON strings "
    "(\\\" and \\n) and preserve the exact indentation of any code in `content`, `target` and "
    "`replacement` fields."
)

WORKSPACE_READ_TOOLS = ("list_files", "search_text", "read_file")
WORKSPACE_EDIT_TOOLS = ("write_file", "edit_file")
COMPUTER_READ_TOOLS = ("get_system_info", "list_processes", "list_os_dir", "capture_screen")
COMPUTER_CONTROL_TOOLS = ("run_terminal", "open_app", "mouse_action", "keyboard_action")
BROWSER_TOOLS = ("navigate", "click", "fill", "done")


def describe_tools(*names: str) -> str:
    return "\n".join(json.dumps({"tool": name, **TOOL_FIELDS[name]}, ensure_ascii=False) for name in names)


def parse_tool_json(raw_text: str, *, allowed: tuple[str, ...] | None = None) -> dict[str, Any]:
    """Take the first complete directive, ignoring surrounding prose and later objects."""
    decoder = json.JSONDecoder()
    cursor = 0
    while (start := raw_text.find("{", cursor)) >= 0:
        try:
            obj, cursor = decoder.raw_decode(raw_text, start)
        except json.JSONDecodeError:
            cursor = start + 1
            continue
        if not isinstance(obj, dict):
            continue
        name = obj.get("tool") or obj.get("action")
        if not isinstance(name, str):
            if isinstance(obj.get("answer"), str):
                return {"tool": "done", "answer": obj["answer"]}
            continue
        tool = name.strip().lower()
        if allowed is not None and tool not in allowed:
            break
        return {**obj, "tool": tool}
    return {"tool": "done", "answer": raw_text.strip()}


def message_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            part["text"] for part in content
            if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str)
        )
    return ""
