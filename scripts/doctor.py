#!/usr/bin/env python3
"""Diagnose SmartCore environment, configuration, secrets, and endpoints."""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
import importlib.util
import json
import os
from pathlib import Path
import socket
import sys
from typing import Any
import urllib.error
import urllib.request

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from check_config import (  # noqa: E402
    check_version_sync,
    collect_environment_references,
    find_litellm_executable,
    load_env_file,
    mask_secret,
    read_config,
    resolve_listener_address,
    resolve_provider_keys,
    validate_config,
)


PROJECT_ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class DiagnosticCheck:
    """Single diagnostic result row."""

    name: str
    status: str  # "ok", "warn", "fail"
    detail: str


def _provider_probe_request(provider: str, api_key: str) -> urllib.request.Request | None:
    """Build a lightweight authenticated GET request without placing keys in URLs."""
    if provider == "gemini":
        return urllib.request.Request(
            "https://generativelanguage.googleapis.com/v1beta/models",
            headers={"x-goog-api-key": api_key},
            method="GET",
        )
    if provider == "deepseek":
        return urllib.request.Request(
            "https://api.deepseek.com/models",
            headers={"Authorization": f"Bearer {api_key}"},
            method="GET",
        )
    if provider == "groq":
        return urllib.request.Request(
            "https://api.groq.com/openai/v1/models",
            headers={"Authorization": f"Bearer {api_key}"},
            method="GET",
        )
    if provider == "openrouter":
        return urllib.request.Request(
            "https://openrouter.ai/api/v1/auth/key",
            headers={"Authorization": f"Bearer {api_key}"},
            method="GET",
        )
    if provider == "openai":
        return urllib.request.Request(
            "https://api.openai.com/v1/models",
            headers={"Authorization": f"Bearer {api_key}"},
            method="GET",
        )
    return None


def probe_provider_key(
    provider: str,
    api_key: str,
    *,
    key_index: int | None = None,
    timeout: float = 5.0,
) -> DiagnosticCheck:
    """Probe provider API reachability and credential validity safely."""
    label = f"provider:{provider}" if key_index is None else f"provider:{provider}#{key_index}"
    request = _provider_probe_request(provider, api_key)
    if request is None:
        return DiagnosticCheck(
            name=label,
            status="warn",
            detail=f"No live probe defined for provider {provider!r} (key {mask_secret(api_key)}).",
        )

    masked = mask_secret(api_key)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            code = getattr(response, "status", 200)
            return DiagnosticCheck(
                name=label,
                status="ok",
                detail=f"{provider} API reachable and key {masked} accepted (HTTP {code}).",
            )
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            return DiagnosticCheck(
                name=label,
                status="fail",
                detail=f"{provider} rejected key {masked} (HTTP {exc.code}).",
            )
        if exc.code == 429:
            return DiagnosticCheck(
                name=label,
                status="warn",
                detail=f"{provider} key {masked} hit rate limit (HTTP 429).",
            )
        return DiagnosticCheck(
            name=label,
            status="warn",
            detail=f"{provider} returned HTTP {exc.code} for key {masked}.",
        )
    except Exception as exc:
        return DiagnosticCheck(
            name=label,
            status="warn",
            detail=f"Could not reach {provider} ({type(exc).__name__}).",
        )


def check_local_gateway(
    host: str, port: int, master_key: str = "", *, timeout: float = 2.0
) -> DiagnosticCheck:
    """Check whether the local gateway port is open and responds to health checks."""
    probe_host = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host
    try:
        with socket.create_connection((probe_host, port), timeout=timeout):
            pass
    except OSError:
        return DiagnosticCheck(
            name="gateway",
            status="warn",
            detail=f"No listener detected at http://{probe_host}:{port} (proxy is currently stopped).",
        )

    url = f"http://{probe_host}:{port}/health/liveliness"
    headers = {"Authorization": f"Bearer {master_key}"} if master_key else {}
    req = urllib.request.Request(url, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return DiagnosticCheck(
                name="gateway",
                status="ok",
                detail=f"Gateway live at http://{probe_host}:{port} (HTTP {resp.status}).",
            )
    except urllib.error.HTTPError as exc:
        return DiagnosticCheck(
            name="gateway",
            status="warn",
            detail=f"Port {port} is open, health check returned HTTP {exc.code}.",
        )
    except Exception as exc:
        return DiagnosticCheck(
            name="gateway",
            status="warn",
            detail=f"Port {port} is open, health check failed ({type(exc).__name__}).",
        )


def run_diagnostics(
    *,
    config_path: Path,
    env_path: Path,
    host: str | None = None,
    port: int | None = None,
    offline: bool = False,
    allow_partial_providers: bool = False,
    project_root: Path = PROJECT_ROOT,
) -> dict[str, Any]:
    """Run all SmartCore diagnostic checks and return a structured report."""
    checks: list[DiagnosticCheck] = []

    py_ok = sys.version_info >= (3, 10)
    checks.append(
        DiagnosticCheck(
            name="python",
            status="ok" if py_ok else "fail",
            detail=f"Python {sys.version.split()[0]}",
        )
    )

    has_litellm = importlib.util.find_spec("litellm") is not None
    litellm_bin = find_litellm_executable()
    if has_litellm and litellm_bin:
        checks.append(
            DiagnosticCheck(
                name="litellm",
                status="ok",
                detail=f"LiteLLM installed ({litellm_bin}).",
            )
        )
    else:
        checks.append(
            DiagnosticCheck(
                name="litellm",
                status="fail",
                detail="LiteLLM proxy is not installed. Run: python -m pip install -r requirements.txt",
            )
        )

    version_errors = check_version_sync(project_root)
    if version_errors:
        checks.append(
            DiagnosticCheck(
                name="version_sync",
                status="warn",
                detail="; ".join(version_errors),
            )
        )
    else:
        checks.append(
            DiagnosticCheck(
                name="version_sync",
                status="ok",
                detail="requirements.txt and docker-compose.yml LiteLLM versions match.",
            )
        )

    if env_path.is_file():
        try:
            load_env_file(env_path)
            checks.append(
                DiagnosticCheck(
                    name="env_file",
                    status="ok",
                    detail=f"Loaded {env_path}.",
                )
            )
        except ValueError as exc:
            checks.append(
                DiagnosticCheck(
                    name="env_file",
                    status="fail",
                    detail=str(exc),
                )
            )
    else:
        checks.append(
            DiagnosticCheck(
                name="env_file",
                status="warn",
                detail=f"{env_path} not found. Run: python scripts/start_proxy.py --init",
            )
        )

    config: Any = None
    try:
        config = read_config(config_path)
    except ValueError as exc:
        checks.append(DiagnosticCheck(name="config", status="fail", detail=str(exc)))

    master_key_var = "LITELLM_MASTER_KEY"
    if isinstance(config, dict):
        general = config.get("general_settings")
        if isinstance(general, dict):
            refs = collect_environment_references({"master_key": general.get("master_key")})
            if refs:
                master_key_var = next(iter(refs))

    master_key = os.environ.get(master_key_var, "").strip()
    if not master_key:
        checks.append(
            DiagnosticCheck(
                name=f"secret:{master_key_var}",
                status="fail",
                detail=f"{master_key_var} is missing or empty.",
            )
        )
    elif not master_key.startswith("sk-") or len(master_key) < 24:
        checks.append(
            DiagnosticCheck(
                name=f"secret:{master_key_var}",
                status="fail",
                detail=f"{master_key_var} must start with 'sk-' and be at least 24 characters.",
            )
        )
    else:
        checks.append(
            DiagnosticCheck(
                name=f"secret:{master_key_var}",
                status="ok",
                detail=f"{master_key_var} configured [{mask_secret(master_key)}].",
            )
        )

    if config is not None:
        errors, references = validate_config(
            config,
            check_environment=True,
            allow_partial_providers=allow_partial_providers,
        )
        if errors:
            checks.append(
                DiagnosticCheck(
                    name="config",
                    status="fail",
                    detail=" | ".join(errors),
                )
            )
        else:
            checks.append(
                DiagnosticCheck(
                    name="config",
                    status="ok",
                    detail=f"{config_path} valid ({len(references)} secret references).",
                )
            )

        provider_var_map: dict[str, str] = {}
        for dep in config.get("model_list", []) if isinstance(config, dict) else []:
            if not isinstance(dep, dict):
                continue
            params = dep.get("litellm_params")
            if not isinstance(params, dict):
                continue
            model_str = str(params.get("model", ""))
            provider = model_str.split("/", 1)[0] if "/" in model_str else "unknown"
            for ref in collect_environment_references(params):
                provider_var_map[ref] = provider

        for ref in sorted(provider_var_map):
            keys = resolve_provider_keys(ref)
            provider = provider_var_map[ref]
            if not keys:
                checks.append(
                    DiagnosticCheck(
                        name=f"secret:{ref}",
                        status="warn" if allow_partial_providers else "fail",
                        detail=f"{ref} is missing or empty.",
                    )
                )
                continue

            preview = ", ".join(mask_secret(k) for k in keys[:3])
            suffix = f" (+{len(keys) - 3} more)" if len(keys) > 3 else ""
            checks.append(
                DiagnosticCheck(
                    name=f"secret:{ref}",
                    status="ok",
                    detail=f"{ref}: {len(keys)} key(s) configured [{preview}{suffix}].",
                )
            )
            if not offline:
                for idx, key in enumerate(keys[:5], start=1):
                    key_idx = idx if len(keys) > 1 else None
                    checks.append(
                        probe_provider_key(provider, key, key_index=key_idx)
                    )

    try:
        resolved_host, resolved_port = resolve_listener_address(host, port)
        checks.append(check_local_gateway(resolved_host, resolved_port, master_key))
    except ValueError as exc:
        checks.append(
            DiagnosticCheck(
                name="gateway",
                status="fail",
                detail=str(exc),
            )
        )

    has_failures = any(item.status == "fail" for item in checks)
    return {
        "healthy": not has_failures,
        "checks": [asdict(item) for item in checks],
    }


def format_diagnostics(report: dict[str, Any]) -> str:
    """Format diagnostic checks for terminal display."""
    badges = {"ok": "[OK]", "warn": "[WARN]", "fail": "[FAIL]"}
    lines = ["SmartCore Doctor Report"]
    for item in report["checks"]:
        badge = badges.get(item["status"], "[INFO]")
        lines.append(f"  {badge} {item['name']}: {item['detail']}")
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--config",
        type=Path,
        default=PROJECT_ROOT / "config.yaml",
        help="LiteLLM YAML configuration path.",
    )
    parser.add_argument(
        "--env-file",
        type=Path,
        default=PROJECT_ROOT / ".env",
        help="Environment file path.",
    )
    parser.add_argument("--host", help="Gateway host (default: HOST or 127.0.0.1).")
    parser.add_argument("--port", type=int, help="Gateway port (default: PORT or 4000).")
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Skip live HTTP checks against upstream providers.",
    )
    parser.add_argument(
        "--allow-partial-providers",
        action="store_true",
        help="Allow missing keys as long as at least one provider is configured.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Output diagnostics as JSON.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    report = run_diagnostics(
        config_path=args.config,
        env_path=args.env_file,
        host=args.host,
        port=args.port,
        offline=args.offline,
        allow_partial_providers=args.allow_partial_providers,
    )
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(format_diagnostics(report))
    return 0 if report["healthy"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
