#!/usr/bin/env python3
"""Initialize, validate, diagnose, and start the SmartCore LiteLLM gateway."""

from __future__ import annotations

import argparse
import importlib.util
import os
from pathlib import Path
import subprocess
import sys

import yaml

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from check_config import (  # noqa: E402
    build_runtime_config,
    ensure_env_file,
    find_litellm_executable,
    load_env_file,
    read_config,
    resolve_listener_address,
    validate_config,
)
from doctor import format_diagnostics, run_diagnostics  # noqa: E402
from presets import get_preset_names, write_preset_config  # noqa: E402
from stats import format_stats_report, reset_stats, summarize_stats  # noqa: E402


PROJECT_ROOT = Path(__file__).resolve().parent.parent


def get_runtime_config_path() -> Path:
    data_dir = os.environ.get("SMARTCORE_DATA_DIR", "").strip()
    base = Path(data_dir) if data_dir else PROJECT_ROOT
    return base / ".smartcore" / "runtime_config.yaml"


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
    parser.add_argument("--host", help="Listener host (default: HOST or 127.0.0.1).")
    parser.add_argument("--port", type=int, help="Listener port (default: PORT or 4000).")
    parser.add_argument(
        "--init",
        action="store_true",
        help="Initialize .env from .env.example and auto-generate LITELLM_MASTER_KEY.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Overwrite existing .env values when combined with --init.",
    )
    parser.add_argument(
        "--preset",
        choices=get_preset_names(),
        help="Write a built-in routing preset to --config (for use with --init or standalone).",
    )
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="Validate configuration and secrets without starting LiteLLM.",
    )
    parser.add_argument(
        "--allow-partial-providers",
        action="store_true",
        help="Start with only the providers that currently have API keys configured.",
    )
    parser.add_argument(
        "--doctor",
        action="store_true",
        help="Run gateway, configuration, and upstream provider diagnostics.",
    )
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Skip live provider network checks when running --doctor.",
    )
    parser.add_argument(
        "--stats",
        action="store_true",
        help="Print local SmartCore usage and fallback statistics and exit.",
    )
    parser.add_argument(
        "--reset-stats",
        action="store_true",
        help="Reset local usage statistics database and exit.",
    )
    parser.add_argument(
        "--no-stats",
        action="store_true",
        help="Disable local request telemetry callback while running the proxy.",
    )
    return parser


def _handle_init(args: argparse.Namespace) -> int:
    result = ensure_env_file(
        args.env_file,
        PROJECT_ROOT / ".env.example",
        force=args.force,
    )
    status = "Created" if result["created"] else "Updated"
    print(f"[OK] {status} {result['path']}.")
    if result["generated_master_key"]:
        print("[OK] Generated a fresh LITELLM_MASTER_KEY in .env.")
    else:
        print("[INFO] Preserved existing LITELLM_MASTER_KEY in .env.")

    if args.preset:
        write_preset_config(args.preset, args.config)
        print(f"[OK] Applied routing preset {args.preset!r} to {args.config}.")

    print("Next steps:")
    print(f"  1. Add your provider API key(s) in {args.env_file}.")
    print("  2. Run: python scripts/start_proxy.py --doctor")
    print("  3. Start gateway: python scripts/start_proxy.py")
    return 0


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    if args.reset_stats:
        target = reset_stats()
        print(f"[OK] Reset SmartCore stats in {target}.")
        return 0

    if args.stats:
        print(format_stats_report(summarize_stats()))
        return 0

    if args.init:
        return _handle_init(args)

    if args.preset:
        write_preset_config(args.preset, args.config)
        print(f"[OK] Applied routing preset {args.preset!r} to {args.config}.")

    if args.doctor:
        report = run_diagnostics(
            config_path=args.config,
            env_path=args.env_file,
            host=args.host,
            port=args.port,
            offline=args.offline,
            allow_partial_providers=args.allow_partial_providers,
            project_root=PROJECT_ROOT,
        )
        print(format_diagnostics(report))
        return 0 if report["healthy"] else 1

    try:
        load_env_file(args.env_file)
        config = read_config(args.config)
        host, port = resolve_listener_address(args.host, args.port)
    except ValueError as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1

    errors, references = validate_config(
        config,
        check_environment=True,
        allow_partial_providers=args.allow_partial_providers,
    )
    if errors:
        print("[ERROR] SmartCore configuration is not ready:", file=sys.stderr)
        for error in errors:
            print(f"  - {error}", file=sys.stderr)
        print(
            "Run 'python scripts/start_proxy.py --init' to create .env "
            "or pass '--allow-partial-providers' if you configured only one provider.",
            file=sys.stderr,
        )
        return 1

    runtime_config, extra_env, metadata = build_runtime_config(
        config,
        allow_partial_providers=args.allow_partial_providers,
        enable_stats=not args.no_stats,
    )
    if metadata["skipped_deployments"]:
        skipped = ", ".join(metadata["skipped_deployments"])
        print(
            f"[WARN] Partial-provider mode: skipped unconfigured deployments ({skipped})."
        )
    multi_pools = {
        var: count for var, count in metadata["key_counts"].items() if count > 1
    }
    if multi_pools:
        pool_summary = ", ".join(f"{var}={count}" for var, count in sorted(multi_pools.items()))
        print(f"[INFO] Multi-key load balancing enabled ({pool_summary}).")

    print(
        f"[OK] Configuration is valid ({len(references)} secret references, "
        f"{metadata['active_deployments']} active deployment(s)). "
        f"Gateway: http://{host}:{port}/v1"
    )
    if args.check_only:
        return 0

    if importlib.util.find_spec("litellm") is None:
        print(
            "[ERROR] LiteLLM is not installed. Run: "
            "python -m pip install -r requirements.txt",
            file=sys.stderr,
        )
        return 1

    litellm_executable = find_litellm_executable()
    if not litellm_executable:
        print(
            "[ERROR] The LiteLLM command was not found in this Python environment. "
            "Reinstall requirements.txt.",
            file=sys.stderr,
        )
        return 1

    runtime_config_path = get_runtime_config_path()
    runtime_config_path.parent.mkdir(parents=True, exist_ok=True)
    runtime_config_path.write_text(
        yaml.safe_dump(runtime_config, sort_keys=False, allow_unicode=False),
        encoding="utf-8",
    )

    child_env = os.environ.copy()
    child_env.update(extra_env)
    child_env.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")
    existing_pythonpath = child_env.get("PYTHONPATH", "").strip()
    root_str = str(PROJECT_ROOT)
    if root_str not in existing_pythonpath.split(os.pathsep):
        child_env["PYTHONPATH"] = (
            f"{root_str}{os.pathsep}{existing_pythonpath}"
            if existing_pythonpath
            else root_str
        )

    command = [
        litellm_executable,
        "--config",
        str(runtime_config_path.resolve()),
        "--host",
        host,
        "--port",
        str(port),
    ]
    print("[INFO] Starting LiteLLM. Press Ctrl+C to stop.")
    try:
        return subprocess.call(command, cwd=PROJECT_ROOT, env=child_env)
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
