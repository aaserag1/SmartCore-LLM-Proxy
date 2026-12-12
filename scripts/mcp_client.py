"""MCP (Model Context Protocol) client: server config, live connections, tool calls.

SmartCore acts as an MCP *client*. Users register servers (local stdio processes
or remote Streamable HTTP / SSE endpoints) in ``.smartcore/mcp_servers.json``
using the common ``mcpServers`` layout, so configs from other MCP hosts can be
pasted in as-is. Studio agents then see the tools of the servers selected for a
chat and call them through the JSON-text agent protocol (see ``mcp_agent.py``).

Security model:
- Only the user registers servers (Studio UI/API). Launch definitions
  (command/args/cwd/env/url) are fingerprinted when saved from the UI; a
  hand-edited or imported definition stays "untrusted" until confirmed.
- ``${VAR}`` references in ``env``/``headers`` resolve from the key vault
  (.env) at connect time, so secrets do not have to live in the config file.
- Tools without ``readOnlyHint`` require per-call approval unless the user put
  them on the server's ``alwaysAllow`` list.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import threading
import time
import uuid
from contextlib import AsyncExitStack
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

SERVER_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$")
ENV_REF_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")
TRANSPORTS = ("stdio", "http", "sse")
CONNECT_TIMEOUT_S = 45.0
DEFAULT_CALL_TIMEOUT_S = 120.0
MAX_CALL_TIMEOUT_S = 900.0
ERROR_RETRY_AFTER_S = 20.0
MAX_RESULT_CHARS = 12000
CLIENT_NAME = "smartcore-studio"


class McpError(RuntimeError):
    """User-facing MCP failure (bad config, connection error, tool failure)."""


def mcp_available() -> bool:
    try:
        import mcp  # noqa: F401
    except ImportError:
        return False
    return True


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def describe_exception(exc: BaseException) -> str:
    """Flatten anyio exception groups into the first meaningful message."""
    while isinstance(exc, BaseExceptionGroup) and exc.exceptions:
        exc = exc.exceptions[0]
    text = str(exc).strip()
    return f"{type(exc).__name__}: {text}" if text else type(exc).__name__


# -- config ---------------------------------------------------------------------


def _str_map(raw: Any, field_name: str) -> dict[str, str]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ValueError(f"`{field_name}` must be an object of string values.")
    return {str(k): str(v) for k, v in raw.items()}


def normalize_server_config(raw: Any) -> dict[str, Any]:
    """Validate one ``mcpServers`` entry and return it in canonical form."""
    if not isinstance(raw, dict):
        raise ValueError("Server config must be a JSON object.")
    kind = str(raw.get("type") or raw.get("transport") or "").strip().lower()
    if kind in ("streamable-http", "streamable_http", "streamablehttp", "https"):
        kind = "http"
    if not kind:
        kind = "stdio" if raw.get("command") else "http" if raw.get("url") else ""
    if kind not in TRANSPORTS:
        raise ValueError("Set `command` for a local (stdio) server or `url` for a remote server.")

    cfg: dict[str, Any] = {"type": kind}
    if kind == "stdio":
        command = str(raw.get("command") or "").strip()
        if not command:
            raise ValueError("A stdio server needs a `command`.")
        args = raw.get("args") or []
        if not isinstance(args, list):
            raise ValueError("`args` must be a list of strings.")
        cfg.update(command=command, args=[str(a) for a in args], env=_str_map(raw.get("env"), "env"))
        cwd = str(raw.get("cwd") or "").strip()
        if cwd:
            cfg["cwd"] = cwd
    else:
        url = str(raw.get("url") or "").strip()
        if not re.match(r"^https?://[^\s]+$", url, re.IGNORECASE):
            raise ValueError("A remote server needs an http(s) `url`.")
        cfg.update(url=url, headers=_str_map(raw.get("headers"), "headers"))

    timeout = raw.get("timeout")
    if timeout not in (None, ""):
        try:
            seconds = float(timeout)
        except (TypeError, ValueError) as exc:
            raise ValueError("`timeout` must be a number of seconds.") from exc
        cfg["timeout"] = max(1.0, min(seconds, MAX_CALL_TIMEOUT_S))
    allow = raw.get("alwaysAllow") or []
    if not isinstance(allow, list):
        raise ValueError("`alwaysAllow` must be a list of tool names.")
    cfg["alwaysAllow"] = sorted({str(name) for name in allow if str(name).strip()})
    cfg["disabled"] = bool(raw.get("disabled", False))
    description = str(raw.get("description") or "").strip()
    if description:
        cfg["description"] = description[:300]
    return cfg


def launch_fingerprint(cfg: dict[str, Any]) -> str:
    """Hash everything that decides what runs or where requests go."""
    launch = {key: cfg.get(key) for key in ("type", "command", "args", "cwd", "env", "url")}
    return hashlib.sha256(json.dumps(launch, sort_keys=True).encode("utf-8")).hexdigest()


def resolve_env_refs(values: dict[str, str], env_map: dict[str, str]) -> dict[str, str]:
    missing: list[str] = []

    def _sub(match: re.Match[str]) -> str:
        name = match.group(1)
        value = env_map.get(name) or os.environ.get(name)
        if value is None or value == "":
            missing.append(name)
            return ""
        return value

    resolved = {key: ENV_REF_RE.sub(_sub, value) for key, value in values.items()}
    if missing:
        raise McpError(
            "Missing secret(s) " + ", ".join(sorted(set(missing))) + ". Add them in the Key Vault (.env)."
        )
    return resolved


def parse_import_payload(text: str) -> dict[str, Any]:
    """Accept ``{"mcpServers": {...}}``, ``{"servers": {...}}`` or a bare name→config map."""
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError("Expected a JSON object.")
    servers = data.get("mcpServers") or data.get("servers") or data
    if not isinstance(servers, dict) or not servers:
        raise ValueError("No servers found. Paste an `mcpServers` object.")
    return servers


class McpConfigStore:
    """``mcp_servers.json`` (user-editable) plus trust fingerprints kept separately."""

    def __init__(self, data_root: Path) -> None:
        base = data_root / ".smartcore"
        self.config_path = base / "mcp_servers.json"
        self.state_path = base / "mcp_state.json"
        self._lock = threading.RLock()

    @staticmethod
    def _read_json(path: Path) -> dict[str, Any]:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    @staticmethod
    def _write_json(path: Path, data: dict[str, Any]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, path)

    def _raw_document(self) -> dict[str, Any]:
        doc = self._read_json(self.config_path)
        if not isinstance(doc.get("mcpServers"), dict):
            doc["mcpServers"] = {}
        return doc

    def raw_servers(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._raw_document()["mcpServers"])

    def servers(self) -> dict[str, dict[str, Any]]:
        """Normalized configs; invalid entries are reported via an ``error`` key."""
        result: dict[str, dict[str, Any]] = {}
        for name, raw in self.raw_servers().items():
            try:
                result[name] = normalize_server_config(raw)
            except ValueError as exc:
                result[name] = {"type": "invalid", "error": str(exc), "disabled": True, "alwaysAllow": []}
        return result

    def get(self, name: str) -> dict[str, Any]:
        cfg = self.servers().get(name)
        if cfg is None:
            raise KeyError(name)
        if cfg.get("type") == "invalid":
            raise McpError(f"Server {name!r} has an invalid config: {cfg['error']}")
        return cfg

    def _trusted(self) -> dict[str, str]:
        state = self._read_json(self.state_path)
        trusted = state.get("trusted")
        return {str(k): str(v) for k, v in trusted.items()} if isinstance(trusted, dict) else {}

    def _set_trusted(self, name: str, fingerprint: str | None) -> None:
        state = self._read_json(self.state_path)
        trusted = self._trusted()
        if fingerprint is None:
            trusted.pop(name, None)
        else:
            trusted[name] = fingerprint
        state["trusted"] = trusted
        self._write_json(self.state_path, state)

    def is_trusted(self, name: str, cfg: dict[str, Any]) -> bool:
        return self._trusted().get(name) == launch_fingerprint(cfg)

    def save(self, name: str, raw: dict[str, Any], *, trust: bool, previous_name: str | None = None) -> dict[str, Any]:
        if not SERVER_NAME_RE.match(name):
            raise ValueError("Server name must be 1-48 letters, digits, '-' or '_'.")
        cfg = normalize_server_config(raw)
        stored = {k: v for k, v in cfg.items() if k != "type" and v not in ({}, [], None, False, "")}
        if cfg["type"] == "stdio":
            stored["args"] = cfg["args"]
        else:
            stored["type"] = cfg["type"]
        with self._lock:
            doc = self._raw_document()
            if previous_name and previous_name != name:
                if name in doc["mcpServers"]:
                    raise ValueError(f"A server named {name!r} already exists.")
                doc["mcpServers"].pop(previous_name, None)
                self._set_trusted(previous_name, None)
            doc["mcpServers"][name] = stored
            self._write_json(self.config_path, doc)
            if trust:
                self._set_trusted(name, launch_fingerprint(cfg))
        return cfg

    def delete(self, name: str) -> None:
        with self._lock:
            doc = self._raw_document()
            if name not in doc["mcpServers"]:
                raise KeyError(name)
            doc["mcpServers"].pop(name)
            self._write_json(self.config_path, doc)
            self._set_trusted(name, None)

    def update_fields(self, name: str, **fields: Any) -> dict[str, Any]:
        """Change non-launch fields (disabled/alwaysAllow) without touching trust."""
        with self._lock:
            doc = self._raw_document()
            raw = doc["mcpServers"].get(name)
            if not isinstance(raw, dict):
                raise KeyError(name)
            for key, value in fields.items():
                if value in (None, False, []):
                    raw.pop(key, None)
                else:
                    raw[key] = value
            self._write_json(self.config_path, doc)
        return self.get(name)

    def trust(self, name: str) -> None:
        with self._lock:
            self._set_trusted(name, launch_fingerprint(self.get(name)))


# -- tools & results ---------------------------------------------------------------


@dataclass(frozen=True)
class McpTool:
    server: str
    name: str
    description: str
    input_schema: dict[str, Any]
    read_only: bool
    destructive: bool
    title: str = ""

    def as_dict(self, *, always_allow: bool = False) -> dict[str, Any]:
        return {
            "name": self.name,
            "title": self.title,
            "description": self.description,
            "input_schema": self.input_schema,
            "read_only": self.read_only,
            "destructive": self.destructive,
            "always_allow": always_allow,
        }


def tool_from_listing(server: str, data: dict[str, Any]) -> McpTool:
    annotations = data.get("annotations") or {}
    return McpTool(
        server=server,
        name=str(data.get("name") or ""),
        title=str(data.get("title") or annotations.get("title") or ""),
        description=str(data.get("description") or "").strip(),
        input_schema=data.get("inputSchema") if isinstance(data.get("inputSchema"), dict) else {},
        read_only=annotations.get("readOnlyHint") is True,
        destructive=annotations.get("destructiveHint") is not False and annotations.get("readOnlyHint") is not True,
    )


def _clip(text: str, limit: int = MAX_RESULT_CHARS) -> str:
    if len(text) <= limit:
        return text
    head = int(limit * 0.7)
    return f"{text[:head]}\n... [{len(text) - limit} characters truncated] ...\n{text[-(limit - head):]}"


def format_call_result(data: dict[str, Any]) -> tuple[str, bool]:
    """Turn a CallToolResult dump into plain text for models and the UI."""
    parts: list[str] = []
    for item in data.get("content") or []:
        kind = item.get("type")
        if kind == "text":
            parts.append(str(item.get("text") or ""))
        elif kind == "image":
            parts.append(f"[image {item.get('mimeType', '')}, {len(str(item.get('data') or '')) * 3 // 4} bytes]")
        elif kind == "audio":
            parts.append(f"[audio {item.get('mimeType', '')}]")
        elif kind == "resource":
            res = item.get("resource") or {}
            parts.append(str(res.get("text")) if res.get("text") else f"[resource {res.get('uri', '')}]")
        elif kind == "resource_link":
            parts.append(f"[resource link {item.get('name', '')}: {item.get('uri', '')}]")
    text = "\n".join(p for p in parts if p).strip()
    structured = data.get("structuredContent")
    if not text and structured is not None:
        text = json.dumps(structured, ensure_ascii=False, indent=2)
    return _clip(text or "(empty result)"), bool(data.get("isError"))


# -- connections -------------------------------------------------------------------


class _Connection:
    """One live MCP session, owned by a dedicated task so the SDK's anyio
    contexts are entered and exited in the same task."""

    def __init__(self, name: str, cfg: dict[str, Any], env_map: dict[str, str], log_path: Path) -> None:
        self.name = name
        self.cfg = cfg
        self.fingerprint = launch_fingerprint(cfg)
        self.status = "connecting"
        self.error = ""
        self.failed_at = 0.0
        self.tools: list[McpTool] = []
        self.server_info: dict[str, Any] = {}
        self.session: Any = None
        self.loop = asyncio.get_running_loop()
        self._env_map = env_map
        self._log_path = log_path
        self._ready = asyncio.Event()
        self._stop = asyncio.Event()
        self._task = asyncio.create_task(self._run(), name=f"mcp:{name}")

    async def _open_transport(self, stack: AsyncExitStack) -> tuple[Any, Any]:
        kind = self.cfg["type"]
        if kind == "stdio":
            from mcp.client.stdio import StdioServerParameters, stdio_client

            env = resolve_env_refs(self.cfg.get("env") or {}, self._env_map)
            self._log_path.parent.mkdir(parents=True, exist_ok=True)
            errlog = stack.enter_context(open(self._log_path, "a", encoding="utf-8", errors="replace"))
            errlog.write(f"\n--- {_now()} starting {self.cfg['command']} ---\n")
            errlog.flush()
            params = StdioServerParameters(
                command=self.cfg["command"],
                args=list(self.cfg.get("args") or []),
                env=env or None,
                cwd=self.cfg.get("cwd") or None,
            )
            return await stack.enter_async_context(stdio_client(params, errlog=errlog))

        headers = resolve_env_refs(self.cfg.get("headers") or {}, self._env_map)
        if kind == "sse":
            from mcp.client.sse import sse_client

            return await stack.enter_async_context(sse_client(self.cfg["url"], headers=headers or None, timeout=30.0))

        import httpx2
        from mcp.client.streamable_http import streamable_http_client
        from mcp.shared._httpx_utils import create_mcp_http_client

        http_client = create_mcp_http_client(headers=headers or None, timeout=httpx2.Timeout(30.0, read=300.0))
        await stack.enter_async_context(http_client)
        return await stack.enter_async_context(streamable_http_client(self.cfg["url"], http_client=http_client))

    async def _run(self) -> None:
        from mcp.client.session import ClientSession
        from mcp.types import Implementation

        try:
            async with AsyncExitStack() as stack:
                read, write = await self._open_transport(stack)
                session = await stack.enter_async_context(
                    ClientSession(read, write, client_info=Implementation(name=CLIENT_NAME, version="2.0.0"))
                )
                init = await session.initialize()
                info = init.model_dump(by_alias=True, exclude_none=True)
                self.server_info = {
                    "name": (info.get("serverInfo") or {}).get("name", ""),
                    "version": (info.get("serverInfo") or {}).get("version", ""),
                    "protocol_version": info.get("protocolVersion", ""),
                    "instructions": str(info.get("instructions") or "")[:1000],
                }
                self.tools = await self._list_all_tools(session)
                self.session = session
                self.status = "connected"
                self._ready.set()
                await self._stop.wait()
        except asyncio.CancelledError:
            if not self._ready.is_set() and self.status != "error":
                self._fail("Connection cancelled.")
        except BaseException as exc:  # noqa: BLE001 - surfaced to the UI, never raised
            self._fail(str(exc) if isinstance(exc, McpError) else describe_exception(exc))
        finally:
            self.session = None
            if self.status == "connected":
                self.status = "disconnected"
            self._ready.set()

    def _fail(self, message: str) -> None:
        tail = self.stderr_tail()
        self.status = "error"
        self.error = message + (f"\n{tail}" if tail else "")
        self.failed_at = time.monotonic()

    async def _list_all_tools(self, session: Any) -> list[McpTool]:
        tools: list[McpTool] = []
        cursor: str | None = None
        for _ in range(20):  # pagination guard
            if cursor:
                from mcp.types import PaginatedRequestParams

                listed = await session.list_tools(params=PaginatedRequestParams(cursor=cursor))
            else:
                listed = await session.list_tools()
            data = listed.model_dump(by_alias=True, exclude_none=True)
            tools.extend(tool_from_listing(self.name, item) for item in data.get("tools") or [])
            cursor = data.get("nextCursor")
            if not cursor:
                break
        return [tool for tool in tools if tool.name]

    def stderr_tail(self, lines: int = 8) -> str:
        if self.cfg.get("type") != "stdio":
            return ""
        try:
            text = self._log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""
        tail = text.rsplit("--- ", 1)[-1].splitlines()[1:]
        return "\n".join(tail[-lines:]).strip()

    async def wait_ready(self, timeout_s: float) -> None:
        try:
            await asyncio.wait_for(self._ready.wait(), timeout_s)
        except asyncio.TimeoutError:
            self._fail(f"Timed out after {int(timeout_s)}s while starting the server.")
            await self.close()

    def mark_broken(self, message: str) -> None:
        self._fail(message)
        self._stop.set()

    async def close(self) -> None:
        self._stop.set()
        if self._task.done():
            return
        try:
            await asyncio.wait_for(asyncio.shield(self._task), 5.0)
        except (asyncio.TimeoutError, Exception):
            self._task.cancel()
            try:
                await self._task
            except BaseException:  # noqa: BLE001
                pass


class McpManager:
    """Owns MCP connections plus approval-gated MCP tool actions."""

    def __init__(self, data_root: Path, *, env_provider: Callable[[], dict[str, str]] | None = None) -> None:
        self.store = McpConfigStore(data_root)
        self.log_dir = data_root / ".smartcore" / "logs"
        self.env_provider = env_provider or (lambda: dict(os.environ))
        self._conns: dict[str, _Connection] = {}
        self._actions: dict[str, dict[str, Any]] = {}
        self._action_tasks: dict[str, asyncio.Task[Any]] = {}

    # -- connections -----------------------------------------------------------
    def _current(self, name: str) -> _Connection | None:
        conn = self._conns.get(name)
        if conn is None:
            return None
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = None
        if conn.loop is not loop and (loop is not None or conn.loop.is_closed()):
            # Created on another (possibly closed) event loop; unusable here.
            self._conns.pop(name, None)
            return None
        return conn

    async def connect(self, name: str, *, force: bool = False) -> _Connection:
        if not mcp_available():
            raise McpError("The `mcp` Python package is not installed (pip install -r requirements.txt).")
        try:
            cfg = self.store.get(name)
        except KeyError as exc:
            raise McpError(f"MCP server {name!r} is not configured.") from exc
        if cfg.get("disabled"):
            raise McpError(f"MCP server {name!r} is disabled.")
        if not self.store.is_trusted(name, cfg):
            raise McpError(f"MCP server {name!r} changed outside Studio; confirm it in Integrations first.")

        conn = self._current(name)
        if conn is not None:
            stale = conn.fingerprint != launch_fingerprint(cfg) or conn.status == "disconnected"
            recent_error = conn.status == "error" and time.monotonic() - conn.failed_at < ERROR_RETRY_AFTER_S
            if conn.status == "error" and recent_error and not force and not stale:
                raise McpError(conn.error)
            if force or stale or conn.status == "error":
                await conn.close()
                conn = None
        if conn is None:
            conn = _Connection(name, cfg, self.env_provider(), self.log_dir / f"mcp-{name}.log")
            self._conns[name] = conn
        conn.cfg = cfg  # pick up timeout / alwaysAllow edits without reconnecting
        await conn.wait_ready(CONNECT_TIMEOUT_S)
        if conn.status != "connected":
            raise McpError(conn.error or f"MCP server {name!r} is not connected.")
        return conn

    async def disconnect(self, name: str) -> None:
        conn = self._current(name)
        if conn is not None:
            self._conns.pop(name, None)
            await conn.close()

    async def shutdown(self) -> None:
        for name in list(self._conns):
            try:
                await self.disconnect(name)
            except Exception:  # noqa: BLE001
                pass

    def server_status(self, name: str, cfg: dict[str, Any] | None = None) -> dict[str, Any]:
        cfg = cfg if cfg is not None else self.store.servers().get(name, {})
        conn = self._current(name)
        allow = set(cfg.get("alwaysAllow") or [])
        if cfg.get("type") == "invalid":
            status, error = "invalid", str(cfg.get("error") or "")
        elif cfg.get("disabled"):
            status, error = "disabled", ""
        elif not self.store.is_trusted(name, cfg):
            status, error = "untrusted", ""
        elif conn is None:
            status, error = "idle", ""
        else:
            status, error = conn.status, conn.error
        tools = conn.tools if conn is not None and status in ("connected", "disconnected") else []
        return {
            "name": name,
            "type": cfg.get("type", "invalid"),
            "command": cfg.get("command", ""),
            "args": cfg.get("args", []),
            "cwd": cfg.get("cwd", ""),
            "env": cfg.get("env", {}),
            "url": cfg.get("url", ""),
            "headers": cfg.get("headers", {}),
            "timeout": cfg.get("timeout"),
            "description": cfg.get("description", ""),
            "disabled": bool(cfg.get("disabled")),
            "trusted": status != "untrusted" and status != "invalid",
            "always_allow": sorted(allow),
            "status": status,
            "error": error,
            "server_info": conn.server_info if conn is not None else {},
            "tools": [tool.as_dict(always_allow=tool.name in allow) for tool in tools],
        }

    def list_servers(self) -> list[dict[str, Any]]:
        return [self.server_status(name, cfg) for name, cfg in sorted(self.store.servers().items())]

    def tool_is_auto(self, tool: McpTool) -> bool:
        try:
            allow = self.store.get(tool.server).get("alwaysAllow") or []
        except (KeyError, McpError):
            return False
        return tool.read_only or tool.name in allow

    async def tools_for(self, servers: list[str]) -> tuple[list[McpTool], list[str]]:
        """Connect to the selected servers; return their tools plus per-server problems."""
        names = [name for name in dict.fromkeys(servers) if name]
        results = await asyncio.gather(*(self.connect(name) for name in names), return_exceptions=True)
        tools: list[McpTool] = []
        notes: list[str] = []
        for name, result in zip(names, results):
            if isinstance(result, BaseException):
                message = str(result) if isinstance(result, McpError) else describe_exception(result)
                notes.append(f"MCP `{name}` unavailable: {(message.splitlines() or ['unknown error'])[0]}")
            else:
                tools.extend(result.tools)
        return tools, notes

    async def call_tool(self, server: str, tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
        conn = await self.connect(server)
        session = conn.session
        if session is None:
            raise McpError(f"MCP server {server!r} is not connected.")
        timeout = float(conn.cfg.get("timeout") or DEFAULT_CALL_TIMEOUT_S)
        started = time.monotonic()
        try:
            result = await session.call_tool(tool, arguments, read_timeout_seconds=timeout)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            message = describe_exception(exc)
            if any(word in message.lower() for word in ("closed", "broken", "endofstream", "connection")):
                conn.mark_broken(message)
            raise McpError(f"{server}/{tool} failed: {message}") from exc
        text, is_error = format_call_result(result.model_dump(by_alias=True, exclude_none=True))
        return {
            "server": server,
            "tool": tool,
            "text": text,
            "is_error": is_error,
            "duration_s": round(time.monotonic() - started, 2),
        }

    # -- approval-gated actions ------------------------------------------------
    def list_actions(self, *, conversation_id: str | None = None) -> list[dict[str, Any]]:
        items = [dict(a) for a in self._actions.values()]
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
        server: str,
        tool: str,
        arguments: dict[str, Any],
        reason: str = "",
        workspace_root: str = "",
        destructive: bool = True,
    ) -> dict[str, Any]:
        action_id = "mcp_" + uuid.uuid4().hex[:12]
        now = _now()
        preview = f"MCP {server} › {tool}\n" + _clip(json.dumps(arguments, ensure_ascii=False, indent=2), 6000)
        action = {
            "id": action_id,
            "scope": "mcp",
            "conversation_id": conversation_id,
            "workspace_root": workspace_root,
            "tool": "mcp_call",
            "args": {"server": server, "name": tool, "arguments": arguments},
            "reason": reason,
            "preview": preview,
            "risk_level": "high" if destructive else "normal",
            "status": "pending",
            "output": "",
            "error": "",
            "created_at": now,
            "updated_at": now,
        }
        self._actions[action_id] = action
        return dict(action)

    async def approve_action(self, action_id: str) -> dict[str, Any]:
        action = self._actions.get(action_id)
        if action is None:
            raise ValueError(f"MCP action {action_id!r} not found.")
        if action["status"] != "pending":
            raise ValueError(f"MCP action is already {action['status']}.")
        action["status"] = "running"
        args = action["args"]
        call = asyncio.create_task(self.call_tool(args["server"], args["name"], dict(args.get("arguments") or {})))
        self._action_tasks[action_id] = call
        try:
            result = await call
            action["status"] = "failed" if result["is_error"] else "executed"
            action["output"] = result["text"]
            if result["is_error"]:
                action["error"] = "The MCP tool reported an error."
        except asyncio.CancelledError:
            if not call.cancelled():
                raise
            action["status"] = "cancelled"
            action["error"] = "MCP tool call was cancelled by the user."
        except Exception as exc:  # noqa: BLE001
            action["status"] = "failed"
            action["error"] = describe_exception(exc) if not isinstance(exc, McpError) else str(exc)
        finally:
            self._action_tasks.pop(action_id, None)
        action["updated_at"] = _now()
        return dict(action)

    def cancel_action(self, action_id: str) -> dict[str, Any]:
        action = self._actions.get(action_id)
        if action is None:
            raise ValueError(f"MCP action {action_id!r} not found.")
        task = self._action_tasks.get(action_id)
        if action["status"] != "running" or task is None or task.done():
            raise ValueError(f"MCP action is not running (status: {action['status']}).")
        task.cancel()
        return {**action, "cancel_requested": True}

    def reject_action(self, action_id: str) -> dict[str, Any]:
        action = self._actions.get(action_id)
        if action is None:
            raise ValueError(f"MCP action {action_id!r} not found.")
        if action["status"] != "pending":
            raise ValueError(f"MCP action is already {action['status']}.")
        action["status"] = "rejected"
        action["updated_at"] = _now()
        return dict(action)
