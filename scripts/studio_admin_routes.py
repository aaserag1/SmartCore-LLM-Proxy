"""Gateway, provider keys, settings, diagnostics, presets, and stats routes."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from check_config import (
    collect_environment_references,
    generate_master_key,
    mask_secret,
    parse_env_file,
    read_config,
    resolve_provider_keys,
    split_key_values,
    update_env_variables,
)
from doctor import probe_provider_key, run_diagnostics
from presets import PRESETS, get_preset_names, write_preset_config
from stats import reset_stats, summarize_stats
from studio_models import (
    GatewayStartBody,
    KeyActionBody,
    KeyProbeBody,
    KeyUpdateBody,
    PresetApplyBody,
    SettingsBody,
)
from studio_runtime import (
    GatewayProcessManager,
    current_studio_port as _current_studio_port,
    effective_env as _effective_env,
    is_loopback_host as _is_loopback_host,
    load_studio_settings as _load_studio_settings,
    save_studio_settings as _save_studio_settings,
)


KNOWN_PROVIDER_ENV_VARS = frozenset(
    {
        "GEMINI_API_KEY",
        "DEEPSEEK_API_KEY",
        "GROQ_API_KEY",
        "OPENROUTER_API_KEY",
        "OPENAI_API_KEY",
        "FAL_KEY",
    }
)


def _allowed_provider_env_vars(config_path: Path) -> set[str]:
    allowed = set(KNOWN_PROVIDER_ENV_VARS)
    try:
        config = read_config(config_path)
    except ValueError:
        return allowed
    for dep in config.get("model_list", []) if isinstance(config, dict) else []:
        if isinstance(dep, dict):
            params = dep.get("litellm_params")
            if isinstance(params, dict):
                allowed.update(collect_environment_references(params))
    allowed.discard("LITELLM_MASTER_KEY")
    return allowed


def _active_preset_name(config: dict[str, Any]) -> str:
    for name, preset in PRESETS.items():
        if config == preset.config:
            return name
    return "custom"


def _build_key_inventory(config_path: Path, env_path: Path) -> dict[str, Any]:
    env_map = _effective_env(env_path)
    config = read_config(config_path)

    known_providers = [
        ("gemini", "GEMINI_API_KEY", "Google Gemini (Chat, Images, Veo)"),
        ("deepseek", "DEEPSEEK_API_KEY", "DeepSeek (Chat & Reasoning)"),
        ("groq", "GROQ_API_KEY", "Groq (Fast Inference)"),
        ("openrouter", "OPENROUTER_API_KEY", "OpenRouter"),
        ("openai", "OPENAI_API_KEY", "OpenAI (Chat & Images)"),
        ("fal", "FAL_KEY", "fal.ai (Images & Video)"),
    ]
    providers: list[dict[str, Any]] = []
    seen_vars: set[str] = set()

    for provider_id, var_name, label in known_providers:
        seen_vars.add(var_name)
        keys = resolve_provider_keys(var_name, env_map)
        providers.append(
            {
                "provider": provider_id,
                "env_var": var_name,
                "pool_var": f"{var_name}S",
                "label": label,
                "configured": len(keys) > 0,
                "key_count": len(keys),
                "keys": [
                    {"index": idx, "masked": mask_secret(val)}
                    for idx, val in enumerate(keys, start=1)
                ],
            }
        )

    master_key = env_map.get("LITELLM_MASTER_KEY", "").strip()
    return {
        "env_exists": env_path.is_file(),
        "master_key": {
            "configured": bool(master_key),
            "valid": master_key.startswith("sk-") and len(master_key) >= 24,
            "masked": mask_secret(master_key) if master_key else "",
            "value": master_key,
        },
        "providers": providers,
        "available_models": [
            str(dep["model_name"])
            for dep in config.get("model_list", [])
            if isinstance(dep, dict) and dep.get("model_name")
        ],
    }


def _rewrite_provider_pool_env(
    env_path: Path, example_path: Path, env_var: str, keys: list[str]
) -> None:
    """Persist a provider's key list cleanly into single + plural env vars."""
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in keys:
        val = item.strip()
        if val and val not in seen:
            seen.add(val)
            cleaned.append(val)

    env_map = parse_env_file(env_path) if env_path.is_file() else {}
    updates: dict[str, str | None] = {}
    # Clear old numbered variables for this provider so UI edits stay canonical
    for existing_name in list(env_map):
        if existing_name.startswith(f"{env_var}_") and existing_name[len(env_var) + 1 :].isdigit():
            updates[existing_name] = None

    pool_var = f"{env_var}S" if not env_var.endswith("S") else env_var
    if not cleaned:
        updates[env_var] = ""
        updates[pool_var] = None
    elif len(cleaned) == 1:
        updates[env_var] = cleaned[0]
        updates[pool_var] = None
    else:
        updates[env_var] = cleaned[0]
        updates[pool_var] = ",".join(cleaned[1:])

    update_env_variables(env_path, updates, example_path=example_path)
    for k, v in updates.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


def create_admin_router(
    *,
    cfg_path: Path,
    env_file: Path,
    example_file: Path,
    cfg_settings_path: Path,
    project_root: Path,
    gateway: GatewayProcessManager,
    stats_db_path: Path | None,
) -> Any:
    from fastapi import APIRouter, HTTPException

    router = APIRouter()

    @router.post("/api/gateway/start")
    def api_gateway_start(body: GatewayStartBody | None = None) -> dict[str, Any]:
        settings = _load_studio_settings(cfg_settings_path)
        payload = body or GatewayStartBody()
        allow_partial = (
            payload.allow_partial_providers
            if payload.allow_partial_providers is not None
            else bool(settings.get("allow_partial_providers", True))
        )
        try:
            return gateway.start(
                host=payload.host or settings.get("host"),
                port=payload.port or settings.get("port"),
                allow_partial_providers=allow_partial,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.post("/api/gateway/stop")
    def api_gateway_stop() -> dict[str, Any]:
        return gateway.stop()

    def _require_provider_env_var(env_var: str) -> str:
        name = env_var.strip()
        if not name.isidentifier() or name not in _allowed_provider_env_vars(cfg_path):
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported provider key variable: {env_var!r}.",
            )
        return name

    @router.post("/api/gateway/restart")
    def api_gateway_restart(body: GatewayStartBody | None = None) -> dict[str, Any]:
        settings = _load_studio_settings(cfg_settings_path)
        payload = body or GatewayStartBody()
        allow_partial = (
            payload.allow_partial_providers
            if payload.allow_partial_providers is not None
            else bool(settings.get("allow_partial_providers", True))
        )
        try:
            return gateway.restart(
                host=payload.host or settings.get("host"),
                port=payload.port or settings.get("port"),
                allow_partial_providers=allow_partial,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @router.get("/api/gateway/logs")
    def api_gateway_logs() -> dict[str, Any]:
        return {"lines": gateway.logs()}

    @router.get("/api/keys")
    def api_get_keys() -> dict[str, Any]:
        return _build_key_inventory(cfg_path, env_file)

    @router.put("/api/keys")
    def api_update_keys(body: KeyUpdateBody) -> dict[str, Any]:
        env_var = _require_provider_env_var(body.env_var)
        if body.keys is not None:
            key_list = body.keys
        elif body.raw_keys is not None:
            key_list = split_key_values(body.raw_keys)
        else:
            raise HTTPException(status_code=400, detail="Provide keys or raw_keys.")
        _rewrite_provider_pool_env(env_file, example_file, env_var, key_list)
        return _build_key_inventory(cfg_path, env_file)

    @router.post("/api/keys/add")
    def api_add_keys(body: KeyUpdateBody) -> dict[str, Any]:
        env_var = _require_provider_env_var(body.env_var)
        additions = (
            body.keys
            if body.keys is not None
            else split_key_values(body.raw_keys or "")
        )
        if not additions:
            raise HTTPException(status_code=400, detail="Provide at least one key to add.")
        existing = resolve_provider_keys(env_var, _effective_env(env_file))
        _rewrite_provider_pool_env(
            env_file, example_file, env_var, existing + additions
        )
        return _build_key_inventory(cfg_path, env_file)

    @router.post("/api/keys/promote")
    def api_promote_key(body: KeyActionBody) -> dict[str, Any]:
        env_var = _require_provider_env_var(body.env_var)
        env_map = _effective_env(env_file)
        keys = resolve_provider_keys(env_var, env_map)
        if body.index > len(keys):
            raise HTTPException(status_code=404, detail="Key index out of range.")
        selected = keys.pop(body.index - 1)
        keys.insert(0, selected)
        _rewrite_provider_pool_env(env_file, example_file, env_var, keys)
        return _build_key_inventory(cfg_path, env_file)

    @router.post("/api/keys/remove")
    def api_remove_key(body: KeyActionBody) -> dict[str, Any]:
        env_var = _require_provider_env_var(body.env_var)
        env_map = _effective_env(env_file)
        keys = resolve_provider_keys(env_var, env_map)
        if body.index > len(keys):
            raise HTTPException(status_code=404, detail="Key index out of range.")
        keys.pop(body.index - 1)
        _rewrite_provider_pool_env(env_file, example_file, env_var, keys)
        return _build_key_inventory(cfg_path, env_file)

    @router.post("/api/keys/probe")
    def api_probe_key(body: KeyProbeBody) -> dict[str, Any]:
        env_var = _require_provider_env_var(body.env_var)
        env_map = _effective_env(env_file)
        keys = resolve_provider_keys(env_var, env_map)
        if body.index > len(keys):
            raise HTTPException(status_code=404, detail="Key index out of range.")
        result = probe_provider_key(
            body.provider, keys[body.index - 1], key_index=body.index
        )
        return {"name": result.name, "status": result.status, "detail": result.detail}

    @router.post("/api/keys/master/rotate")
    def api_rotate_master_key() -> dict[str, Any]:
        new_key = generate_master_key()
        update_env_variables(
            env_file, {"LITELLM_MASTER_KEY": new_key}, example_path=example_file
        )
        os.environ["LITELLM_MASTER_KEY"] = new_key
        return _build_key_inventory(cfg_path, env_file)

    @router.get("/api/presets")
    def api_get_presets() -> dict[str, Any]:
        config = read_config(cfg_path)
        return {
            "active": _active_preset_name(config),
            "presets": [
                {
                    "name": p.name,
                    "summary": p.summary,
                    "summary_ar": p.summary_ar,
                    "models": list(
                        dict.fromkeys(
                            str(d["model_name"])
                            for d in p.config.get("model_list", [])
                            if isinstance(d, dict)
                        )
                    ),
                    "env_vars": sorted(collect_environment_references(p.config.get("model_list", []))),
                }
                for p in PRESETS.values()
            ],
        }

    @router.post("/api/presets/apply")
    def api_apply_preset(body: PresetApplyBody) -> dict[str, Any]:
        if body.preset not in get_preset_names():
            raise HTTPException(status_code=400, detail=f"Unknown preset: {body.preset}")
        write_preset_config(body.preset, cfg_path)
        gw_status = gateway.status()
        if body.restart_if_running and gw_status["status"] in ("running", "starting"):
            settings = _load_studio_settings(cfg_settings_path)
            gw_status = gateway.restart(
                host=settings.get("host"),
                port=settings.get("port"),
                allow_partial_providers=bool(settings.get("allow_partial_providers", True)),
            )
        return {"ok": True, "active": body.preset, "gateway": gw_status}

    @router.get("/api/stats")
    def api_get_stats(hours: int | None = None) -> dict[str, Any]:
        return summarize_stats(stats_db_path, since_hours=hours)

    @router.post("/api/stats/reset")
    def api_reset_stats() -> dict[str, Any]:
        reset_stats(stats_db_path)
        return summarize_stats(stats_db_path)

    @router.get("/api/doctor")
    def api_doctor(offline: bool = True, allow_partial: bool = True) -> dict[str, Any]:
        settings = _load_studio_settings(cfg_settings_path)
        return run_diagnostics(
            config_path=cfg_path,
            env_path=env_file,
            host=settings.get("host"),
            port=settings.get("port"),
            offline=offline,
            allow_partial_providers=allow_partial,
            project_root=project_root,
        )

    @router.get("/api/settings")
    def api_get_settings() -> dict[str, Any]:
        return _load_studio_settings(cfg_settings_path)

    @router.put("/api/settings")
    def api_put_settings(body: SettingsBody) -> dict[str, Any]:
        patch = {k: v for k, v in body.model_dump().items() if v is not None}
        if "language" in patch and patch["language"] not in ("ar", "en"):
            raise HTTPException(status_code=400, detail="Language must be 'ar' or 'en'.")
        if "port" in patch and not (1 <= int(patch["port"]) <= 65535):
            raise HTTPException(status_code=400, detail="Port must be between 1 and 65535.")
        if "host" in patch and not _is_loopback_host(str(patch["host"])):
            raise HTTPException(
                status_code=400,
                detail="The Studio-managed gateway must bind to localhost/loopback only.",
            )
        saved = _save_studio_settings(cfg_settings_path, patch)
        env_updates: dict[str, str | None] = {}
        if "host" in patch:
            env_updates["HOST"] = str(patch["host"])
        if "port" in patch:
            env_updates["PORT"] = str(patch["port"])
        if env_updates:
            update_env_variables(env_file, env_updates, example_path=example_file)
        return saved

    @router.get("/api/integrations")
    def api_integrations() -> dict[str, Any]:
        gw = gateway.status()
        env_map = _effective_env(env_file)
        master_key = env_map.get("LITELLM_MASTER_KEY", "").strip() or "YOUR_LITELLM_MASTER_KEY"
        base_url = gw["url"]
        return {
            "base_url": base_url,
            "master_key_masked": mask_secret(master_key) if master_key != "YOUR_LITELLM_MASTER_KEY" else "",
            "clients": [
                {
                    "id": "hermes",
                    "name": "Hermes AI",
                    "description": "Set OpenAI-compatible gateway URL, API key, and model name.",
                    "config": {
                        "Base URL": base_url,
                        "API Key": master_key,
                        "Model": "smart-core",
                    },
                },
                {
                    "id": "cline",
                    "name": "Cline / Roo Code",
                    "description": "VS Code extension OpenAI Compatible provider settings.",
                    "config": {
                        "API Provider": "OpenAI Compatible",
                        "Base URL": base_url,
                        "API Key": master_key,
                        "Model ID": "smart-core",
                    },
                },
                {
                    "id": "continue",
                    "name": "Continue.dev",
                    "description": "Add to ~/.continue/config.yaml",
                    "snippet": (
                        "models:\n"
                        "  - name: SmartCore Fast\n"
                        "    provider: openai\n"
                        "    model: smart-core\n"
                        f"    apiBase: {base_url}\n"
                        f"    apiKey: {master_key}\n"
                    ),
                },
                {
                    "id": "python",
                    "name": "OpenAI Python SDK",
                    "description": "Drop-in replacement using official OpenAI client.",
                    "snippet": (
                        "from openai import OpenAI\n\n"
                        f"client = OpenAI(base_url={base_url!r}, api_key={master_key!r})\n"
                        'resp = client.chat.completions.create(\n'
                        '    model="smart-core",\n'
                        '    messages=[{"role": "user", "content": "Hello!"}],\n'
                        ")\n"
                        "print(resp.choices[0].message.content)\n"
                    ),
                },
                {
                    "id": "curl",
                    "name": "cURL",
                    "description": "Quick terminal verification command.",
                    "snippet": (
                        f"curl {base_url}/chat/completions \\\n"
                        f'  -H "Authorization: Bearer {master_key}" \\\n'
                        '  -H "Content-Type: application/json" \\\n'
                        '  -d \'{"model":"smart-core","messages":[{"role":"user","content":"Hello!"}]}\'\n'
                    ),
                },
                {
                    "id": "web_bridge",
                    "name": "IDE / OpenAI SDK -> Web Chat Bridge",
                    "description": "Use your active Chrome/Edge or Playwright web chat tab from any OpenAI-compatible client.",
                    "config": {
                        "Base URL": f"http://127.0.0.1:{_current_studio_port()}/v1",
                        "API Key": master_key,
                        "Model": "bridge/auto",
                    },
                },
            ],
        }

    return router
