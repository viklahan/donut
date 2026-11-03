"""Edge configuration from environment (the systemd unit loads the repo .env)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def _env(*names: str, default: str = "") -> str:
    for n in names:
        if v := os.getenv(n):
            return v
    return default


def _default_model() -> str:
    engine = REPO_ROOT / "yolo11n.engine"
    return str(engine if engine.exists() else REPO_ROOT / "yolo11n.pt")


@dataclass(frozen=True)
class EdgeConfig:
    api_url: str = field(default_factory=lambda: _env("DONUT_API_URL", "API_URL",
                                                      default="http://localhost:8000").rstrip("/"))
    api_key: str = field(default_factory=lambda: _env("DONUT_API_KEY", "API_KEY"))
    # Optional allow-list; empty = every active camera registered in the API.
    camera_ids: tuple[str, ...] = field(default_factory=lambda: tuple(
        c.strip() for c in _env("DONUT_CAMERA_IDS").split(",") if c.strip()))
    model_path: str = field(default_factory=lambda: _env("DONUT_MODEL_PATH", default=_default_model()))
    thumb_dir: Path = field(default_factory=lambda: Path(_env("DONUT_THUMB_DIR",
                                                              default=str(REPO_ROOT / "thumbnails"))))
    thumb_ttl_hours: int = field(default_factory=lambda: int(_env("DONUT_THUMB_TTL_HOURS", default="48")))
    thumb_max_width: int = field(default_factory=lambda: int(_env("DONUT_THUMB_MAX_WIDTH", default="1280")))
    training_dir: Path = field(default_factory=lambda: Path(_env("DONUT_TRAINING_DIR",
                                                                 default=str(REPO_ROOT / "training_frames"))))
    training_interval_sec: int = field(default_factory=lambda: int(_env(
        "DONUT_TRAINING_INTERVAL_SEC", "FRAME_SAVE_INTERVAL", default="30")))
    max_training_frames: int = field(default_factory=lambda: int(_env(
        "DONUT_MAX_TRAINING_FRAMES", "MAX_TRAINING_FRAMES", default="10000")))
    capture_timeout_sec: int = field(default_factory=lambda: int(_env("DONUT_CAPTURE_TIMEOUT_SEC", default="20")))
    capture_workers: int = field(default_factory=lambda: int(_env("DONUT_CAPTURE_WORKERS", default="4")))
    camera_refresh_sec: int = 60
    # RTSP cameras are held open and analyzed this often (seconds); HLS keeps interval_sec.
    live_interval_sec: float = field(default_factory=lambda: float(_env("DONUT_LIVE_INTERVAL_SEC", default="1")))
    live_max_side: int = field(default_factory=lambda: int(_env("DONUT_LIVE_MAX_SIDE", default="1280")))

    def validate(self) -> None:
        if not self.api_key:
            raise SystemExit("DONUT_API_KEY is not set (create one with: backend/manage.py create-key edge)")
