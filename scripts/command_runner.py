"""Streaming, cancellable subprocess runner for user-approved shell commands.

Approved ``run_command`` / ``run_terminal`` actions run through :class:`CommandRun`:
stdout/stderr are read incrementally (so the Studio UI can show live output),
the whole process tree can be cancelled (``taskkill /T`` on Windows, process
groups elsewhere), and the final output is kept bounded (head + tail) so huge
build logs never bloat the action store.
"""

from __future__ import annotations

import asyncio
import codecs
import os
import signal
import subprocess
import threading
import time
from dataclasses import dataclass
from typing import Any, AsyncIterator, Callable, Sequence

# Live chunks kept in memory per run for streaming subscribers (oldest dropped first).
LIVE_BUFFER_CHARS = 256_000
# Final per-stream output stored on the action record.
OUTPUT_HEAD_CHARS = 3_000
OUTPUT_TAIL_CHARS = 9_000
TRIM_MARKER = "\n...[output trimmed]...\n"


class CommandCancelledError(RuntimeError):
    """Raised by blocking helpers when the user cancelled the command."""

    def __init__(self, message: str, output: str = "") -> None:
        super().__init__(message)
        self.output = output


class CommandTimeoutError(TimeoutError):
    """Raised by blocking helpers when the command exceeded its time budget."""

    def __init__(self, message: str, output: str = "") -> None:
        super().__init__(message)
        self.output = output


class _HeadTail:
    """Keep the first ``head`` and the last ``tail`` characters of a stream."""

    def __init__(self, head: int = OUTPUT_HEAD_CHARS, tail: int = OUTPUT_TAIL_CHARS) -> None:
        self._head_limit = head
        self._tail_limit = tail
        self._head = ""
        self._tail = ""
        self._trimmed = False

    def add(self, text: str) -> None:
        if len(self._head) < self._head_limit:
            room = self._head_limit - len(self._head)
            self._head += text[:room]
            text = text[room:]
        if not text:
            return
        self._tail += text
        if len(self._tail) > self._tail_limit:
            self._tail = self._tail[-self._tail_limit:]
            self._trimmed = True

    def text(self) -> str:
        return self._head + (TRIM_MARKER if self._trimmed else "") + self._tail


@dataclass
class CommandResult:
    returncode: int | None
    stdout: str
    stderr: str
    cancelled: bool
    timed_out: bool
    duration_s: float

    def combined(self) -> str:
        """Legacy format used by action records: stdout, then a ``[stderr]`` section."""
        text = self.stdout + (f"\n[stderr]\n{self.stderr}" if self.stderr else "")
        return text.strip()


def _kill_process_tree(proc: subprocess.Popen[bytes]) -> None:
    if proc.poll() is not None:
        return
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=15,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.SubprocessError):
            pass
    else:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
        except (OSError, ProcessLookupError):
            pass
    if proc.poll() is None:
        try:
            proc.kill()
        except OSError:
            pass


class CommandRun:
    """One running command. Thread-safe; ``wait()`` blocks until it finishes."""

    def __init__(
        self,
        command: str | Sequence[str],
        *,
        cwd: str | os.PathLike[str],
        shell: bool,
        timeout_s: float,
    ) -> None:
        self.command = command
        self.cwd = str(cwd)
        self.shell = shell
        self.timeout_s = max(1.0, float(timeout_s))
        self._proc: subprocess.Popen[bytes] | None = None
        self._cond = threading.Condition()
        self._chunks: list[tuple[str, str]] = []  # (stream, text)
        self._base = 0  # absolute index of self._chunks[0]
        self._live_chars = 0
        self._outputs = {"stdout": _HeadTail(), "stderr": _HeadTail()}
        self._done = False
        self._cancel_requested = False
        self._timed_out = False
        self._started_at = 0.0
        self._result: CommandResult | None = None
        self._readers: list[threading.Thread] = []

    # -- lifecycle -----------------------------------------------------------
    def start(self) -> None:
        env = os.environ.copy()
        # Make child Python processes (tests, scripts) flush output immediately.
        env.setdefault("PYTHONUNBUFFERED", "1")
        env.setdefault("PYTHONIOENCODING", "utf-8")
        kwargs: dict[str, Any] = {
            "cwd": self.cwd,
            "shell": self.shell,
            "stdin": subprocess.DEVNULL,
            "stdout": subprocess.PIPE,
            "stderr": subprocess.PIPE,
            "env": env,
        }
        if os.name == "nt":
            kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | getattr(
                subprocess, "CREATE_NO_WINDOW", 0
            )
        else:
            kwargs["start_new_session"] = True
        self._started_at = time.monotonic()
        self._proc = subprocess.Popen(self.command, **kwargs)
        for name, pipe in (("stdout", self._proc.stdout), ("stderr", self._proc.stderr)):
            reader = threading.Thread(target=self._read_pipe, args=(name, pipe), daemon=True)
            reader.start()
            self._readers.append(reader)

    def _read_pipe(self, name: str, pipe: Any) -> None:
        decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        try:
            while True:
                data = pipe.read1(8192) if hasattr(pipe, "read1") else pipe.read(8192)
                if not data:
                    break
                text = decoder.decode(data)
                if text:
                    self._append(name, text)
            tail = decoder.decode(b"", final=True)
            if tail:
                self._append(name, tail)
        except (OSError, ValueError):
            pass
        finally:
            try:
                pipe.close()
            except OSError:
                pass

    def _append(self, stream: str, text: str) -> None:
        text = text.replace("\r\n", "\n")
        with self._cond:
            self._outputs[stream].add(text)
            self._chunks.append((stream, text))
            self._live_chars += len(text)
            while self._live_chars > LIVE_BUFFER_CHARS and len(self._chunks) > 1:
                _, dropped = self._chunks.pop(0)
                self._base += 1
                self._live_chars -= len(dropped)
            self._cond.notify_all()

    def cancel(self) -> bool:
        """Request cancellation; returns False if the command already finished."""
        with self._cond:
            if self._done:
                return False
            self._cancel_requested = True
            self._cond.notify_all()
        if self._proc is not None:
            _kill_process_tree(self._proc)
        return True

    def wait(self) -> CommandResult:
        if self._proc is None:
            raise RuntimeError("Command was not started.")
        proc = self._proc
        while True:
            try:
                proc.wait(timeout=0.2)
                break
            except subprocess.TimeoutExpired:
                pass
            if self._cancel_requested:
                _kill_process_tree(proc)
            elif time.monotonic() - self._started_at > self.timeout_s:
                self._timed_out = True
                _kill_process_tree(proc)
        # A surviving grandchild may keep a pipe open; never hang on it.
        for reader in self._readers:
            reader.join(timeout=3)
        with self._cond:
            self._result = CommandResult(
                returncode=proc.returncode,
                stdout=self._outputs["stdout"].text(),
                stderr=self._outputs["stderr"].text(),
                cancelled=self._cancel_requested,
                timed_out=self._timed_out and not self._cancel_requested,
                duration_s=round(time.monotonic() - self._started_at, 2),
            )
            self._done = True
            self._cond.notify_all()
            return self._result

    # -- streaming -----------------------------------------------------------
    @property
    def done(self) -> bool:
        with self._cond:
            return self._done

    @property
    def result(self) -> CommandResult | None:
        with self._cond:
            return self._result

    def read_since(self, cursor: int) -> tuple[list[tuple[str, str]], int, bool, bool]:
        """Return ``(chunks, next_cursor, done, skipped)`` for chunks after ``cursor``."""
        with self._cond:
            skipped = cursor < self._base
            start = max(cursor, self._base) - self._base
            chunks = self._chunks[start:]
            return chunks, self._base + len(self._chunks), self._done, skipped


_RUNS: dict[str, CommandRun] = {}
_RUNS_LOCK = threading.Lock()


def register_run(run_id: str, run: CommandRun) -> None:
    with _RUNS_LOCK:
        _RUNS[run_id] = run


def unregister_run(run_id: str, run: CommandRun | None = None) -> None:
    with _RUNS_LOCK:
        if run is None or _RUNS.get(run_id) is run:
            _RUNS.pop(run_id, None)


def get_run(run_id: str) -> CommandRun | None:
    with _RUNS_LOCK:
        return _RUNS.get(run_id)


def cancel_run(run_id: str) -> bool:
    run = get_run(run_id)
    return run.cancel() if run is not None else False


def run_command_blocking(
    command: str | Sequence[str],
    *,
    cwd: str | os.PathLike[str],
    shell: bool,
    timeout_s: float,
    run_id: str | None = None,
) -> CommandResult:
    """Start a command, register it for streaming/cancel under ``run_id``, and wait."""
    run = CommandRun(command, cwd=cwd, shell=shell, timeout_s=timeout_s)
    if run_id:
        register_run(run_id, run)
    try:
        run.start()
        return run.wait()
    finally:
        if run_id:
            unregister_run(run_id, run)


FINAL_STATUSES = ("executed", "failed", "rejected", "cancelled")


async def stream_action_output(
    action_id: str,
    get_action: Callable[[str], dict[str, Any] | None],
    *,
    poll_s: float = 0.15,
    wait_for_start_s: float = 20.0,
    heartbeat_s: float = 10.0,
) -> AsyncIterator[dict[str, Any]]:
    """Yield live output events for an approved shell action.

    Events: ``output`` (``chunks: [{stream, text}]``), ``exit`` (when the process
    ends) and ``final`` (when no live run exists, carrying the stored action).
    """
    waited = 0.0
    run = get_run(action_id)
    while run is None:
        action = get_action(action_id)
        if action is None:
            yield {"type": "error", "message": "Action not found."}
            return
        if action.get("status") in FINAL_STATUSES or waited >= wait_for_start_s:
            yield {"type": "final", "action": action}
            return
        await asyncio.sleep(poll_s)
        waited += poll_s
        run = get_run(action_id)

    yield {"type": "started"}
    cursor = 0
    idle = 0.0
    while True:
        chunks, cursor, done, skipped = run.read_since(cursor)
        if skipped:
            yield {"type": "output", "chunks": [{"stream": "stdout", "text": TRIM_MARKER}]}
        if chunks:
            merged: list[dict[str, str]] = []
            for stream, text in chunks:
                if merged and merged[-1]["stream"] == stream:
                    merged[-1]["text"] += text
                else:
                    merged.append({"stream": stream, "text": text})
            yield {"type": "output", "chunks": merged}
            idle = 0.0
        if done:
            result = run.result
            yield {
                "type": "exit",
                "returncode": result.returncode if result else None,
                "cancelled": bool(result and result.cancelled),
                "timed_out": bool(result and result.timed_out),
                "duration_s": result.duration_s if result else 0,
            }
            return
        await asyncio.sleep(poll_s)
        idle += poll_s
        if idle >= heartbeat_s:
            idle = 0.0
            yield {"type": "heartbeat"}
