"""Agent Skills library API routes for Studio."""

from __future__ import annotations

from typing import Any

from skills import NAME_RE, SkillRegistry
from studio_models import SkillEnabledBody, SkillSaveBody


def create_skills_router(skill_registry: SkillRegistry) -> Any:
    from fastapi import APIRouter, HTTPException

    router = APIRouter()

    @router.get("/api/skills")
    def api_list_skills(workspace_root: str | None = None) -> dict[str, Any]:
        return skill_registry.list_summaries(workspace_root)

    @router.get("/api/skills/{name}")
    def api_get_skill(name: str, workspace_root: str | None = None) -> dict[str, Any]:
        skill = skill_registry.get(name, workspace_root)
        if skill is None:
            raise HTTPException(status_code=404, detail=f"Skill {name!r} not found.")
        return {**skill.summary(enabled=skill_registry.is_enabled(skill.name)), "body": skill.body}

    @router.put("/api/skills/{name}")
    def api_save_skill(name: str, body: SkillSaveBody) -> dict[str, Any]:
        try:
            skill = skill_registry.save_user_skill(
                name,
                description=body.description,
                body=body.body,
                mode=body.mode,
                allow_mutations=body.allow_mutations,
                argument_hint=body.argument_hint,
                title_ar=body.title_ar,
                description_ar=body.description_ar,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {**skill.summary(enabled=skill_registry.is_enabled(skill.name)), "body": skill.body}

    @router.delete("/api/skills/{name}")
    def api_delete_skill(name: str) -> dict[str, Any]:
        try:
            skill_registry.delete_user_skill(name)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"ok": True}

    @router.post("/api/skills/{name}/enabled")
    def api_set_skill_enabled(name: str, body: SkillEnabledBody) -> dict[str, Any]:
        if not NAME_RE.match(name):
            raise HTTPException(status_code=400, detail="Invalid skill name.")
        # Project skills are only discoverable with their workspace, so toggling by name is allowed.
        skill_registry.set_enabled(name, body.enabled)
        return {"name": name, "enabled": body.enabled}

    return router
