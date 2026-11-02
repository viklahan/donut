"""Runtime configuration, read once from the environment (and the repo-root .env)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(REPO_ROOT / ".env")  # never overrides variables already set


def _bool(name: str, default: bool) -> bool:
    return os.getenv(name, str(default)).strip().lower() in {"1", "true", "yes", "on"}


def _list(name: str) -> list[str]:
    return [v.strip() for v in os.getenv(name, "").split(",") if v.strip()]


@dataclass(frozen=True)
class Settings:
    database_url: str = field(default_factory=lambda: os.environ["DATABASE_URL"])
    # Only needed when the dashboard is served from a different origin than the API.
    cors_origins: list[str] = field(default_factory=lambda: _list("DONUT_CORS_ORIGINS"))
    thumb_dir: Path = field(default_factory=lambda: Path(
        os.getenv("DONUT_THUMB_DIR", str(REPO_ROOT / "thumbnails"))))
    dashboard_dir: Path = field(default_factory=lambda: Path(
        os.getenv("DONUT_DASHBOARD_DIR", str(REPO_ROOT / "camera-dashboard" / "build"))))
    cookie_secure: bool = field(default_factory=lambda: _bool("DONUT_COOKIE_SECURE", False))
    session_ttl_hours: int = field(default_factory=lambda: int(os.getenv("DONUT_SESSION_TTL_HOURS", "168")))
    # A camera with no successful detection for this long is reported offline.
    offline_after_sec: int = field(default_factory=lambda: int(os.getenv("DONUT_OFFLINE_AFTER_SEC", "300")))
    # Repeated yellow/red results on one camera fold into a single open alert within this window.
    alert_dedupe_min: int = field(default_factory=lambda: int(os.getenv("DONUT_ALERT_DEDUPE_MIN", "10")))
    # go2rtc API for the live view (keep it on localhost; Donut fronts it with its own login).
    live_relay_url: str = field(default_factory=lambda: os.getenv("DONUT_LIVE_RELAY", "http://127.0.0.1:1984"))


@lru_cache
def get_settings() -> Settings:
    return Settings()
