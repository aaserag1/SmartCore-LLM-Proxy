"""Local gateway process, Studio settings persistence, and runtime helpers."""

from __future__ import annotations

from collections import deque
import ipaddress
import json
import logging
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any
import urllib.request

from check_config import (
    find_litellm_executable,
    parse_env_file,
    resolve_listener_address,
)

SCRIPTS_DIR = Path(__file__).resolve().parent


def effective_env(env_path: Path) -> dict[str, str]:
    """Merge the process environment with values from a local dotenv file."""
    merged = dict(os.environ)
    if env_path.is_file():
        merged.update(parse_env_file(env_path))
    return merged


def is_loopback_host(host: str) -> bool:
    """Return whether a host is localhost or an IP address on the loopback interface."""
    value = host.strip().strip("[]").split("%", 1)[0].lower()
    if value == "localhost":
        return True
    try:
        return ipaddress.ip_address(value).is_loopback
    except ValueError:
        return False


class GatewayProcessManager:
    """Manage the local LiteLLM proxy process cleanly across platforms."""

    def __init__(self, *, project_root: Path, config_path: Path, env_path: Path) -> None:
        self.project_root = project_root
        self.config_path = config_path
        self.env_path = env_path
        self._lock = threading.RLock()
        self._proc: subprocess.Popen[str] | None = None
        self._logs: deque[str] = deque(maxlen=400)
        self._started_at: float | None = None
        self._host = "127.0.0.1"
        self._port = 4000
        self._allow_partial = False
        self._last_error: str | None = None

    def _append_log(self, line: str) -> None:
        clean = line.rstrip("\r\n")
        if clean:
            self._logs.append(clean)

    def _reader_loop(self, proc: subprocess.Popen[str]) -> None:
        if proc.stdout is None:
            return
        try:
            for line in iter(proc.stdout.readline, ""):
                self._append_log(line)
        except Exception:
            pass

    def _probe_liveliness(self, host: str, port: int) -> bool:
        probe_host = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
        try:
            with socket.create_connection((probe_host, port), timeout=0.6):
                pass
        except OSError:
            return False

        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(
                f"http://{probe_host}:{port}/health/liveliness", timeout=1.2
            ) as resp:
                return resp.status == 200
        except Exception:
            return False

    def status(self) -> dict[str, Any]:
        with self._lock:
            proc = self._proc
            host = self._host
            port = self._port
            started_at = self._started_at
            last_error = self._last_error
            allow_partial = self._allow_partial

        if proc is None:
            state = "running" if self._probe_liveliness(host, port) else "stopped"
            pid = None
        elif proc.poll() is not None:
            code = proc.returncode
            with self._lock:
                self._proc = None
                self._started_at = None
                if code != 0:
                    self._last_error = f"Gateway exited with code {code}."
                last_error = self._last_error
            state = "error" if code != 0 else "stopped"
            pid = None
        else:
            pid = proc.pid
            state = "running" if self._probe_liveliness(host, port) else "starting"

        return {
            "status": state,
            "pid": pid,
            "host": host,
            "port": port,
            "url": f"http://{host}:{port}/v1",
            "allow_partial_providers": allow_partial,
            "uptime_seconds": round(time.time() - started_at, 1) if started_at and pid else 0.0,
            "last_error": last_error,
        }

    def start(
        self,
        *,
        host: str | None = None,
        port: int | None = None,
        allow_partial_providers: bool = False,
    ) -> dict[str, Any]:
        with self._lock:
            if self._proc is not None and self._proc.poll() is None:
                # Safe only because self._lock is an RLock: status() re-acquires it.
                return self.status()

            env_map = effective_env(self.env_path)
            resolved_host, resolved_port = resolve_listener_address(host, port, env_map)
            if not is_loopback_host(resolved_host):
                raise ValueError("The Studio-managed gateway must bind to localhost/loopback only.")
            self._host = resolved_host
            self._port = resolved_port
            self._allow_partial = allow_partial_providers
            self._last_error = None
            self._logs.clear()

            if not getattr(sys, "frozen", False) and find_litellm_executable():
                cmd = [
                    sys.executable,
                    str(SCRIPTS_DIR / "start_proxy.py"),
                    "--config",
                    str(self.config_path),
                    "--env-file",
                    str(self.env_path),
                    "--host",
                    resolved_host,
                    "--port",
                    str(resolved_port),
                ]
                if allow_partial_providers:
                    cmd.append("--allow-partial-providers")
            else:
                exe_or_script = (
                    [sys.executable]
                    if getattr(sys, "frozen", False)
                    else [sys.executable, str(SCRIPTS_DIR / "studio_api.py")]
                )
                cmd = [
                    *exe_or_script,
                    "--mode",
                    "gateway",
                    "--host",
                    resolved_host,
                    "--port",
                    str(resolved_port),
                    "--config",
                    str(self.config_path),
                    "--env-file",
                    str(self.env_path),
                    "--data-dir",
                    str(self.project_root),
                ]

            child_env = os.environ.copy()
            child_env["PYTHONUNBUFFERED"] = "1"
            child_env.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")
            child_env.setdefault("SMARTCORE_DATA_DIR", str(self.project_root))
            studio_port = os.environ.get("SMARTCORE_STUDIO_PORT", "4010").strip() or "4010"
            child_env.setdefault("SMARTCORE_STUDIO_URL", f"http://127.0.0.1:{studio_port}")
            existing_no_proxy = child_env.get("NO_PROXY", "")
            if "127.0.0.1" not in existing_no_proxy:
                child_env["NO_PROXY"] = (
                    f"127.0.0.1,localhost,{existing_no_proxy}".strip(",")
                )

            self._proc = subprocess.Popen(
                cmd,
                cwd=self.project_root,
                env=child_env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
            )
            self._started_at = time.time()
            threading.Thread(
                target=self._reader_loop, args=(self._proc,), daemon=True
            ).start()

        return self.status()

    def stop(self) -> dict[str, Any]:
        with self._lock:
            proc = self._proc
            self._proc = None
            self._started_at = None

        if proc is not None and proc.poll() is None:
            self._append_log("[INFO] Stopping SmartCore gateway...")
            if os.name == "nt":
                subprocess.run(
                    ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                    capture_output=True,
                )
            else:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
        return self.status()

    def restart(
        self,
        *,
        host: str | None = None,
        port: int | None = None,
        allow_partial_providers: bool = False,
    ) -> dict[str, Any]:
        self.stop()
        return self.start(
            host=host,
            port=port,
            allow_partial_providers=allow_partial_providers,
        )

    def logs(self) -> list[str]:
        return list(self._logs)


def load_studio_settings(path: Path) -> dict[str, Any]:
    defaults = {
        "language": "ar",
        "auto_start_gateway": False,
        "allow_partial_providers": True,
        "host": "127.0.0.1",
        "port": 4000,
    }
    if path.is_file():
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                defaults.update(saved)
        except (OSError, json.JSONDecodeError, UnicodeDecodeError) as exc:
            logging.getLogger(__name__).warning(
                "Could not load Studio settings from %s; using defaults (%s).",
                path,
                exc,
            )
    return defaults


def save_studio_settings(path: Path, data: dict[str, Any]) -> dict[str, Any]:
    path.parent.mkdir(parents=True, exist_ok=True)
    current = load_studio_settings(path)
    current.update(data)
    temp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as handle:
            temp_path = Path(handle.name)
            json.dump(current, handle, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        assert temp_path is not None
        os.replace(temp_path, path)
    except Exception:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
        raise
    return current


def current_studio_port() -> int:
    try:
        return int(os.environ.get("SMARTCORE_STUDIO_PORT", "4010") or 4010)
    except ValueError:
        return 4010
