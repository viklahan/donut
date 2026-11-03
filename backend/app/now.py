"""Latest analyzer result per camera, held in memory.

The analyzer pushes one of these every second for live (RTSP) cameras. They are not stored:
detections are written at the analyzer interval, this is only "what's in frame right now".
Safe because the API runs as a single uvicorn worker.
"""
from __future__ import annotations

from datetime import datetime, timezone

_latest: dict[str, dict] = {}


def put(camera_id: str, data: dict) -> None:
    _latest[camera_id] = data


def get(camera_id: str) -> dict | None:
    d = _latest.get(camera_id)
    if d is None:
        return None
    at = d["analyzed_at"]
    if at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    age = (datetime.now(timezone.utc) - at).total_seconds()
    return {**d, "age_ms": max(0, int(age * 1000))}


def drop(camera_id: str) -> None:
    _latest.pop(camera_id, None)
