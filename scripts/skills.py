"""Agent Skills: reusable instruction packs stored as ``<name>/SKILL.md`` folders.

The format follows the open Agent Skills convention (YAML frontmatter with
``name`` + ``description``, Markdown instructions as the body), so skill folders
written for other agents can be dropped in unchanged. SmartCore-specific
optional frontmatter keys:

* ``mode``: ``workspace`` | ``computer`` | ``browser`` | ``chat`` (default: follow the chat toggles)
* ``allow_mutations``: ``false`` forces read-only (a skill can never *enable* mutations)
* ``argument_hint``: placeholder shown after ``/name`` in the composer
* ``title_ar`` / ``description_ar``: Arabic labels for the UI

Skills are loaded from three places; a more specific source overrides a
less specific one with the same name: project > user > builtin.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re
import shutil
from typing import Any

import yaml

SCRIPTS_DIR = Path(__file__).resolve().parent
BUILTIN_SKILLS_DIR = SCRIPTS_DIR.parent / "skills"

SKILL_FILE = "SKILL.md"
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
# Slash commands handled natively by the chat router.
RESERVED_COMMANDS = frozenset({"pc", "web", "image"})
SKILL_MODES = ("workspace", "computer", "browser", "chat")
SOURCE_PRIORITY = {"builtin": 0, "user": 1, "project": 2}
MAX_SKILL_BYTES = 64_000
MAX_CATALOG_SKILLS = 30
INVOCATION_RE = re.compile(r"^/([a-z0-9][a-z0-9-]{0,47})(?:[ \t]+(.*))?$", re.DOTALL)
FRONTMATTER_RE = re.compile(r"^---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|$)(.*)$", re.DOTALL)


@dataclass
class Skill:
    name: str
    description: str
    body: str
    source: str
    path: Path
    mode: str | None = None
    allow_mutations: bool | None = None
    argument_hint: str = ""
    title_ar: str = ""
    description_ar: str = ""
    extra: dict[str, Any] = field(default_factory=dict)

    def summary(self, *, enabled: bool) -> dict[str, Any]:
        return {
            "name": self.name,
            "description": self.description,
            "description_ar": self.description_ar,
            "title_ar": self.title_ar,
            "mode": self.mode,
            "allow_mutations": self.allow_mutations,
            "argument_hint": self.argument_hint,
            "source": self.source,
            "editable": self.source == "user",
            "enabled": enabled,
            "path": str(self.path),
        }


def _as_bool(value: Any) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.strip().lower() in ("true", "yes", "on", "1"):
        return True
    if isinstance(value, str) and value.strip().lower() in ("false", "no", "off", "0"):
        return False
    return None


def parse_skill_markdown(text: str, *, fallback_name: str = "") -> tuple[dict[str, Any], str]:
    """Split SKILL.md into (frontmatter, body). Raises ValueError when invalid."""
    match = FRONTMATTER_RE.match(text.lstrip("\ufeff"))
    if not match:
        raise ValueError("SKILL.md must start with a YAML frontmatter block (--- ... ---).")
    try:
        meta = yaml.safe_load(match.group(1)) or {}
    except yaml.YAMLError as exc:
        raise ValueError(f"Invalid YAML frontmatter: {exc}") from exc
    if not isinstance(meta, dict):
        raise ValueError("Skill frontmatter must be a mapping.")
    meta.setdefault("name", fallback_name)
    return meta, match.group(2).strip()


def load_skill_file(path: Path, source: str) -> Skill:
    if path.stat().st_size > MAX_SKILL_BYTES:
        raise ValueError(f"{path} is larger than {MAX_SKILL_BYTES} bytes.")
    meta, body = parse_skill_markdown(path.read_text(encoding="utf-8"), fallback_name=path.parent.name)
    name = str(meta.get("name") or "").strip().lower()
    if not NAME_RE.match(name):
        raise ValueError(f"Invalid skill name {name!r} (use lowercase letters, digits and dashes).")
    description = " ".join(str(meta.get("description") or "").split())
    if not description:
        raise ValueError(f"Skill {name!r} needs a description.")
    if not body:
        raise ValueError(f"Skill {name!r} has no instructions.")
    mode = str(meta.get("mode") or "").strip().lower() or None
    if mode is not None and mode not in SKILL_MODES:
        raise ValueError(f"Skill {name!r} has unknown mode {mode!r}.")
    known = {"name", "description", "mode", "allow_mutations", "argument_hint", "title_ar", "description_ar"}
    return Skill(
        name=name,
        description=description,
        body=body,
        source=source,
        path=path,
        mode=mode,
        allow_mutations=_as_bool(meta.get("allow_mutations")),
        argument_hint=str(meta.get("argument_hint") or "").strip(),
        title_ar=str(meta.get("title_ar") or "").strip(),
        description_ar=" ".join(str(meta.get("description_ar") or "").split()),
        extra={k: v for k, v in meta.items() if k not in known},
    )


def render_skill_markdown(
    *,
    name: str,
    description: str,
    body: str,
    mode: str | None = None,
    allow_mutations: bool | None = None,
    argument_hint: str = "",
    title_ar: str = "",
    description_ar: str = "",
) -> str:
    meta: dict[str, Any] = {"name": name, "description": description}
    if title_ar:
        meta["title_ar"] = title_ar
    if description_ar:
        meta["description_ar"] = description_ar
    if mode:
        meta["mode"] = mode
    if allow_mutations is not None:
        meta["allow_mutations"] = allow_mutations
    if argument_hint:
        meta["argument_hint"] = argument_hint
    front = yaml.safe_dump(meta, sort_keys=False, allow_unicode=True).strip()
    return f"---\n{front}\n---\n\n{body.strip()}\n"


def parse_invocation(text: str) -> tuple[str, str] | None:
    """``"/fix-tests  only api"`` -> ``("fix-tests", "only api")``; None for non-commands."""
    match = INVOCATION_RE.match(text.strip())
    if not match or match.group(1) in RESERVED_COMMANDS:
        return None
    return match.group(1), (match.group(2) or "").strip()


def render_skill_prompt(skill: Skill, arguments: str) -> str:
    """The user-turn text an agent receives when a skill is invoked."""
    request = arguments or "(no extra arguments — apply the skill to the current context)"
    return (
        f"The user invoked the skill `/{skill.name}`. Follow these skill instructions exactly.\n\n"
        f"<skill name=\"{skill.name}\">\n{skill.body}\n</skill>\n\n"
        f"User arguments: {request}"
    )


class SkillRegistry:
    """Discover skills from builtin, user and project folders; persist enable state."""

    def __init__(self, data_root: Path, *, builtin_dir: Path | None = None) -> None:
        override = os.environ.get("SMARTCORE_SKILLS_DIR", "").strip()
        self.builtin_dir = builtin_dir or (Path(override) if override else BUILTIN_SKILLS_DIR)
        self.user_dir = data_root / ".smartcore" / "skills"
        self.state_path = data_root / ".smartcore" / "skills_state.json"

    # -- discovery -------------------------------------------------------------
    @staticmethod
    def project_dir(workspace_root: str | Path | None) -> Path | None:
        if not workspace_root:
            return None
        return Path(workspace_root) / ".smartcore" / "skills"

    def _sources(self, workspace_root: str | Path | None) -> list[tuple[str, Path]]:
        sources = [("builtin", self.builtin_dir), ("user", self.user_dir)]
        project = self.project_dir(workspace_root)
        if project is not None:
            sources.append(("project", project))
        return sources

    def scan(self, workspace_root: str | Path | None = None) -> tuple[dict[str, Skill], list[dict[str, str]]]:
        """Return ``(skills by name, load errors)``; higher-priority sources win."""
        skills: dict[str, Skill] = {}
        errors: list[dict[str, str]] = []
        for source, folder in self._sources(workspace_root):
            if not folder.is_dir():
                continue
            for skill_file in sorted(folder.glob(f"*/{SKILL_FILE}")):
                try:
                    skill = load_skill_file(skill_file, source)
                except (OSError, UnicodeDecodeError, ValueError) as exc:
                    errors.append({"path": str(skill_file), "error": str(exc)})
                    continue
                current = skills.get(skill.name)
                if current is None or SOURCE_PRIORITY[source] >= SOURCE_PRIORITY[current.source]:
                    skills[skill.name] = skill
        return skills, errors

    # -- enable state ----------------------------------------------------------
    def _disabled(self) -> set[str]:
        try:
            data = json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return set()
        values = data.get("disabled") if isinstance(data, dict) else None
        return {str(v) for v in values} if isinstance(values, list) else set()

    def set_enabled(self, name: str, enabled: bool) -> None:
        disabled = self._disabled()
        (disabled.discard if enabled else disabled.add)(name)
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"disabled": sorted(disabled)}, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self.state_path)

    def is_enabled(self, name: str) -> bool:
        return name not in self._disabled()

    # -- queries ---------------------------------------------------------------
    def list_summaries(self, workspace_root: str | Path | None = None) -> dict[str, Any]:
        skills, errors = self.scan(workspace_root)
        disabled = self._disabled()
        items = [s.summary(enabled=s.name not in disabled) for s in skills.values()]
        items.sort(key=lambda item: (-SOURCE_PRIORITY[item["source"]], item["name"]))
        return {"skills": items, "errors": errors}

    def get(self, name: str, workspace_root: str | Path | None = None, *, enabled_only: bool = False) -> Skill | None:
        skill = self.scan(workspace_root)[0].get(name)
        if skill is None or (enabled_only and not self.is_enabled(name)):
            return None
        return skill

    def catalog(self, workspace_root: str | Path | None = None) -> list[dict[str, str]]:
        """Compact ``[{name, description}]`` of enabled skills for agent system prompts."""
        skills, _ = self.scan(workspace_root)
        disabled = self._disabled()
        entries = [
            {"name": s.name, "description": s.description[:200]}
            for s in sorted(skills.values(), key=lambda s: s.name)
            if s.name not in disabled
        ]
        return entries[:MAX_CATALOG_SKILLS]

    # -- user skill CRUD -------------------------------------------------------
    def save_user_skill(
        self,
        name: str,
        *,
        description: str,
        body: str,
        mode: str | None = None,
        allow_mutations: bool | None = None,
        argument_hint: str = "",
        title_ar: str = "",
        description_ar: str = "",
    ) -> Skill:
        name = name.strip().lower()
        if not NAME_RE.match(name):
            raise ValueError("Skill name must be 1-48 lowercase letters, digits or dashes.")
        if name in RESERVED_COMMANDS:
            raise ValueError(f"/{name} is a built-in command and cannot be used as a skill name.")
        if mode and mode not in SKILL_MODES:
            raise ValueError(f"Unknown skill mode {mode!r}.")
        if not description.strip():
            raise ValueError("Skill description is required.")
        if not body.strip():
            raise ValueError("Skill instructions are required.")
        text = render_skill_markdown(
            name=name,
            description=" ".join(description.split()),
            body=body,
            mode=mode or None,
            allow_mutations=allow_mutations,
            argument_hint=argument_hint.strip(),
            title_ar=title_ar.strip(),
            description_ar=" ".join(description_ar.split()),
        )
        if len(text.encode("utf-8")) > MAX_SKILL_BYTES:
            raise ValueError(f"Skill is larger than {MAX_SKILL_BYTES} bytes.")
        target = self.user_dir / name / SKILL_FILE
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix(".tmp")
        tmp.write_text(text, encoding="utf-8")
        tmp.replace(target)
        return load_skill_file(target, "user")

    def delete_user_skill(self, name: str) -> None:
        if not NAME_RE.match(name):
            raise ValueError("Invalid skill name.")
        folder = self.user_dir / name
        if not (folder / SKILL_FILE).is_file():
            raise ValueError(f"User skill {name!r} not found.")
        shutil.rmtree(folder)
        self.set_enabled(name, True)


def skills_catalog_prompt(catalog: list[dict[str, str]]) -> str:
    """System-prompt block listing skills the agent may load with ``use_skill``."""
    if not catalog:
        return ""
    lines = "\n".join(f"- {item['name']}: {item['description']}" for item in catalog)
    return (
        "\n\nSkills (reusable instruction packs). If one clearly matches the request, load its "
        "instructions first with {\"tool\": \"use_skill\", \"name\": \"<skill>\"}, then follow them:\n"
        + lines
    )


def use_skill_observation(registry: SkillRegistry | None, name: str, workspace_root: str | Path | None) -> tuple[str, str]:
    """Run the ``use_skill`` tool: returns ``(trace summary, observation text)``."""
    clean = str(name or "").strip().lstrip("/").lower()
    skill = registry.get(clean, workspace_root, enabled_only=True) if registry and clean else None
    if skill is None:
        return f"use_skill `{clean}` not found", json.dumps({"error": f"Skill {clean!r} is not available."})
    return (
        f"Loaded skill `{skill.name}`",
        f"<skill name=\"{skill.name}\">\n{skill.body}\n</skill>\nFollow these instructions for the current request.",
    )
