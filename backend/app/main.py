"""Donut API application."""
import logging
from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .config import get_settings
from .db import init_db
from .models import utcnow
from .routers import alerts, auth, cameras, detections, system

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
VERSION = "2.0.0"


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


def create_app() -> FastAPI:
    cfg = get_settings()
    app = FastAPI(title="Donut API", version=VERSION, lifespan=lifespan,
                  docs_url="/api/docs", openapi_url="/api/openapi.json")

    if cfg.cors_origins:
        app.add_middleware(CORSMiddleware, allow_origins=cfg.cors_origins, allow_credentials=True,
                           allow_methods=["GET", "POST", "PATCH", "DELETE"],
                           allow_headers=["Content-Type", "X-API-Key"])

    @app.get("/health", tags=["system"])
    @app.get("/api/v1/health", tags=["system"], include_in_schema=False)
    def health():
        return {"status": "ok", "version": VERSION, "timestamp": utcnow().isoformat() + "Z"}

    api = APIRouter(prefix="/api/v1")
    for r in (auth.router, cameras.router, detections.router, alerts.router, system.router):
        api.include_router(r)
    app.include_router(api)

    # Serve the built dashboard (single origin: no CORS, cookie auth just works).
    dist = cfg.dashboard_dir
    if (dist / "index.html").is_file():
        if (dist / "static").is_dir():
            app.mount("/static", StaticFiles(directory=dist / "static"), name="static")
        if (dist / "assets").is_dir():
            app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            if path.startswith("api/"):
                raise HTTPException(404, "Not found")
            f = (dist / path).resolve()
            if path and f.is_file() and dist.resolve() in f.parents:
                return FileResponse(f)
            return FileResponse(dist / "index.html", headers={"Cache-Control": "no-cache"})

    return app


app = create_app()
