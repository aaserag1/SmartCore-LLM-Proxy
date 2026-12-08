#!/usr/bin/env python3
"""Built-in routing presets for SmartCore LLM Proxy."""

from __future__ import annotations

import argparse
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml


@dataclass(frozen=True)
class PresetDefinition:
    """Metadata and configuration template for a SmartCore routing preset."""

    name: str
    summary: str
    summary_ar: str
    config: dict[str, Any]


def _deployment(model_name: str, provider_model: str, api_key_env: str) -> dict[str, Any]:
    return {
        "model_name": model_name,
        "litellm_params": {
            "model": provider_model,
            "api_key": f"os.environ/{api_key_env}",
        },
    }


PRESETS: dict[str, PresetDefinition] = {
    "default": PresetDefinition(
        name="default",
        summary="Gemini primary + DeepSeek fallback for fast chat (smart-core) and deep reasoning (smart-reasoning).",
        summary_ar="الوضع الافتراضي: Gemini أساسي وDeepSeek احتياطي للمحادثات السريعة (smart-core) والتفكير العميق (smart-reasoning).",
        config={
            "model_list": [
                _deployment("smart-core", "gemini/gemini-2.5-flash", "GEMINI_API_KEY"),
                _deployment("deepseek-chat", "deepseek/deepseek-chat", "DEEPSEEK_API_KEY"),
                _deployment("smart-reasoning", "gemini/gemini-2.5-pro", "GEMINI_API_KEY"),
                _deployment(
                    "deepseek-reasoner",
                    "deepseek/deepseek-reasoner",
                    "DEEPSEEK_API_KEY",
                ),
            ],
            "router_settings": {
                "routing_strategy": "simple-shuffle",
                "num_retries": 2,
                "timeout": 120,
                "allowed_fails": 2,
                "cooldown_time": 60,
                "fallbacks": [
                    {"smart-core": ["deepseek-chat"]},
                    {"smart-reasoning": ["deepseek-reasoner"]},
                ],
                "context_window_fallbacks": [
                    {"smart-core": ["deepseek-chat"]},
                    {"smart-reasoning": ["deepseek-reasoner"]},
                ],
            },
            "general_settings": {
                "master_key": "os.environ/LITELLM_MASTER_KEY",
            },
        },
    ),
    "free-tier": PresetDefinition(
        name="free-tier",
        summary="Multi-provider fallback chain prioritizing free/low-cost tiers (Gemini -> Groq -> OpenRouter -> DeepSeek).",
        summary_ar="سلسلة بدائل اقتصادية/مجانية متعددة المزودين (Gemini ثم Groq ثم OpenRouter ثم DeepSeek).",
        config={
            "model_list": [
                _deployment("smart-core", "gemini/gemini-2.5-flash", "GEMINI_API_KEY"),
                _deployment("groq-fast", "groq/llama-3.3-70b-versatile", "GROQ_API_KEY"),
                _deployment(
                    "openrouter-free",
                    "openrouter/meta-llama/llama-3.3-70b-instruct:free",
                    "OPENROUTER_API_KEY",
                ),
                _deployment("deepseek-chat", "deepseek/deepseek-chat", "DEEPSEEK_API_KEY"),
                _deployment("smart-reasoning", "gemini/gemini-2.5-pro", "GEMINI_API_KEY"),
                _deployment(
                    "deepseek-reasoner",
                    "deepseek/deepseek-reasoner",
                    "DEEPSEEK_API_KEY",
                ),
            ],
            "router_settings": {
                "routing_strategy": "simple-shuffle",
                "num_retries": 2,
                "timeout": 120,
                "allowed_fails": 2,
                "cooldown_time": 60,
                "fallbacks": [
                    {"smart-core": ["groq-fast", "openrouter-free", "deepseek-chat"]},
                    {"smart-reasoning": ["deepseek-reasoner", "deepseek-chat"]},
                ],
                "context_window_fallbacks": [
                    {"smart-core": ["deepseek-chat"]},
                    {"smart-reasoning": ["deepseek-reasoner"]},
                ],
            },
            "general_settings": {
                "master_key": "os.environ/LITELLM_MASTER_KEY",
            },
        },
    ),
    "coding": PresetDefinition(
        name="coding",
        summary="Coding-agent preset for Cline, Continue, Roo Code, and Hermes AI with smart-fast, smart-core, and smart-reasoning.",
        summary_ar="إعداد مخصص لأدوات البرمجة مثل Cline وContinue وHermes AI مع مسار سريع ومتوسط وتفكير عميق.",
        config={
            "model_list": [
                _deployment("smart-core", "gemini/gemini-2.5-flash", "GEMINI_API_KEY"),
                _deployment("deepseek-chat", "deepseek/deepseek-chat", "DEEPSEEK_API_KEY"),
                _deployment("smart-reasoning", "gemini/gemini-2.5-pro", "GEMINI_API_KEY"),
                _deployment(
                    "deepseek-reasoner",
                    "deepseek/deepseek-reasoner",
                    "DEEPSEEK_API_KEY",
                ),
                _deployment("smart-fast", "groq/llama-3.1-8b-instant", "GROQ_API_KEY"),
            ],
            "router_settings": {
                "routing_strategy": "simple-shuffle",
                "num_retries": 3,
                "timeout": 120,
                "allowed_fails": 2,
                "cooldown_time": 45,
                "fallbacks": [
                    {"smart-core": ["deepseek-chat"]},
                    {"smart-reasoning": ["deepseek-reasoner"]},
                    {"smart-fast": ["smart-core", "deepseek-chat"]},
                ],
                "context_window_fallbacks": [
                    {"smart-core": ["deepseek-chat"]},
                    {"smart-reasoning": ["deepseek-reasoner"]},
                    {"smart-fast": ["smart-core"]},
                ],
            },
            "general_settings": {
                "master_key": "os.environ/LITELLM_MASTER_KEY",
            },
        },
    ),
}


def get_preset_names() -> tuple[str, ...]:
    """Return available preset names in display order."""
    return tuple(PRESETS.keys())


def get_preset_config(name: str) -> dict[str, Any]:
    """Return a deep copy of the configuration mapping for the given preset."""
    if name not in PRESETS:
        available = ", ".join(get_preset_names())
        raise ValueError(f"Unknown preset {name!r}. Available presets: {available}.")
    return deepcopy(PRESETS[name].config)


def render_preset_yaml(name: str) -> str:
    """Serialize a named preset to clean YAML."""
    config = get_preset_config(name)
    return yaml.safe_dump(config, sort_keys=False, allow_unicode=False)


def write_preset_config(name: str, output_path: Path) -> None:
    """Write a named preset directly to a YAML config path."""
    output_path.write_text(render_preset_yaml(name), encoding="utf-8")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--list",
        action="store_true",
        help="List all built-in routing presets.",
    )
    parser.add_argument(
        "--apply",
        choices=get_preset_names(),
        help="Write the selected preset to --output.",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=Path(__file__).resolve().parent.parent / "config.yaml",
        help="Destination YAML path for --apply (default: config.yaml).",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.list or not args.apply:
        for preset in PRESETS.values():
            print(f"- {preset.name}: {preset.summary}")
        if not args.apply:
            return 0

    write_preset_config(args.apply, args.output)
    print(f"[OK] Wrote preset {args.apply!r} to {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
