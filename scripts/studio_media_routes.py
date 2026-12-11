"""Image/video generation and local media serving API routes."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from media_studio import MediaStore, generate_image, start_video_job
from studio_models import ImageGenerateBody, VideoGenerateBody
from studio_runtime import effective_env


def create_media_router(
    media_store: MediaStore,
    *,
    media_root: Path,
    env_path: Path,
    background_tasks: set[Any],
) -> Any:
    from fastapi import APIRouter, HTTPException
    from fastapi.responses import FileResponse

    router = APIRouter()

    @router.get("/api/media/images")
    def api_list_images() -> dict[str, Any]:
        return {"items": media_store.list_assets(kind="image")}

    @router.post("/api/media/images")
    async def api_generate_image(body: ImageGenerateBody) -> dict[str, Any]:
        env_map = effective_env(env_path)
        try:
            return await generate_image(
                store=media_store,
                media_root=media_root,
                environ=env_map,
                prompt=body.prompt,
                provider=body.provider,
                model=body.model,
                aspect_ratio=body.aspect_ratio,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @router.get("/api/media/videos")
    def api_list_videos() -> dict[str, Any]:
        return {"items": media_store.list_assets(kind="video")}

    @router.post("/api/media/videos")
    async def api_generate_video(body: VideoGenerateBody) -> dict[str, Any]:
        env_map = effective_env(env_path)
        try:
            return await start_video_job(
                store=media_store,
                media_root=media_root,
                environ=env_map,
                prompt=body.prompt,
                provider=body.provider,
                model=body.model,
                aspect_ratio=body.aspect_ratio,
                duration_seconds=body.duration_seconds,
                background_tasks=background_tasks,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

    @router.get("/api/media/jobs/{asset_id}")
    def api_get_media_job(asset_id: str) -> dict[str, Any]:
        item = media_store.get_asset(asset_id)
        if item is None:
            raise HTTPException(status_code=404, detail="Media asset not found.")
        return item

    @router.get("/api/media/files/{folder}/{filename}")
    def api_serve_media_file(folder: str, filename: str) -> FileResponse:
        if folder not in ("browser", "computer", "images", "videos"):
            raise HTTPException(status_code=404, detail="Unknown media folder.")
        if Path(filename).name != filename or filename in ("", ".", ".."):
            raise HTTPException(status_code=400, detail="Invalid filename.")
        target = media_root / folder / filename
        if not target.is_file():
            raise HTTPException(status_code=404, detail="Media file not found.")
        return FileResponse(target)

    return router
