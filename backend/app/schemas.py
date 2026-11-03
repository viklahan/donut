"""Request/response models. Datetimes are serialised as UTC with a trailing Z."""
from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Annotated, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer

from .models import AlertLevel

def _utc_iso(d: datetime) -> str:
    if d.tzinfo is not None:
        d = d.astimezone(timezone.utc).replace(tzinfo=None)
    return d.isoformat(timespec="milliseconds") + "Z"


UtcDatetime = Annotated[datetime, PlainSerializer(_utc_iso, return_type=str)]
CameraStatus = Literal["online", "offline", "error", "inactive"]


class _Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ── auth ────────────────────────────────────────────────────────────────────

class LoginIn(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=256)


class MeOut(BaseModel):
    kind: str
    id: str
    name: str


# ── cameras ─────────────────────────────────────────────────────────────────

class CameraIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    rtsp_url: str = Field(min_length=4, max_length=1000)
    description: Optional[str] = Field(None, max_length=500)
    location: Optional[str] = Field(None, max_length=200)
    is_active: bool = True


class CameraPatch(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    rtsp_url: Optional[str] = Field(None, min_length=4, max_length=1000)
    description: Optional[str] = Field(None, max_length=500)
    location: Optional[str] = Field(None, max_length=200)
    is_active: Optional[bool] = None


class CameraOut(_Out):
    id: str
    name: str
    rtsp_url: str
    description: Optional[str]
    location: Optional[str]
    is_active: bool
    status: CameraStatus
    last_heartbeat: Optional[UtcDatetime]
    last_seen_at: Optional[UtcDatetime]
    last_error: Optional[str]
    created_at: UtcDatetime
    detection_count_24h: int = 0
    open_alerts: int = 0
    latest_frame_url: Optional[str] = None
    latest_vehicle_count: Optional[int] = None


class CameraStatusIn(BaseModel):
    """Edge report for a capture attempt that did not produce a detection."""
    ok: bool
    error: Optional[str] = Field(None, max_length=500)


class ProbeIn(BaseModel):
    """A candidate camera to check before it is added."""
    stream_url: str = Field(min_length=4, max_length=1000)
    thumb_url: Optional[str] = Field(None, max_length=1000)
    refresh: bool = False  # bypass the short result cache


class StreamProbe(BaseModel):
    ok: bool
    kind: Literal["hls", "http", "rtsp", "unknown"]
    latency_ms: Optional[int] = None
    http_status: Optional[int] = None
    resolution: Optional[str] = None
    error: Optional[str] = None
    # HLS only, read from the media playlist. A player can show nothing newer than the last
    # closed segment, and RFC 8216 6.3.3 has players start 3 target durations from the end.
    target_sec: Optional[int] = None
    segment_sec: Optional[float] = None
    delay_min_sec: Optional[float] = None
    delay_typical_sec: Optional[int] = None


class ThumbProbe(BaseModel):
    ok: bool
    latency_ms: Optional[int] = None
    http_status: Optional[int] = None
    content_type: Optional[str] = None
    bytes: Optional[int] = None
    last_modified: Optional[UtcDatetime] = None
    age_sec: Optional[int] = None
    error: Optional[str] = None


class ProbeOut(BaseModel):
    verdict: Literal["live", "stale", "offline"]
    reason: str
    checked_at: UtcDatetime
    stream: StreamProbe
    thumbnail: Optional[ThumbProbe] = None


class LiveOffer(BaseModel):
    sdp: str = Field(..., max_length=65536)


class LiveAnswer(BaseModel):
    sdp: str


# ── detections ──────────────────────────────────────────────────────────────

class NowIn(BaseModel):
    """What the analyzer saw in its latest frame. Boxes are [label, conf, x1, y1, x2, y2], 0..1."""
    analyzed_at: datetime
    alert_level: AlertLevel = AlertLevel.GREEN
    vehicle_count: int = Field(0, ge=0)
    reasoning: str = Field("", max_length=1000)
    objects: list[str] = Field(default_factory=list, max_length=200)
    processing_time_ms: int = Field(0, ge=0)
    frame_width: int = Field(0, ge=0)
    frame_height: int = Field(0, ge=0)
    boxes: list[tuple[str, float, float, float, float, float]] = Field(default_factory=list, max_length=300)
    # True when the frame came off a stream the analyzer holds open; one-shot grabs are False
    live: bool = False


class NowOut(NowIn):
    age_ms: int


class DetectionIn(BaseModel):
    camera_id: str
    alert_level: AlertLevel = AlertLevel.GREEN
    objects: list[str] = Field(default_factory=list, max_length=500)
    anomalies: list[str] = Field(default_factory=list, max_length=50)
    reasoning: str = Field("", max_length=4000)
    vehicle_count: Optional[int] = Field(None, ge=0)
    model_used: Optional[str] = Field(None, max_length=100)
    processing_time_ms: int = Field(0, ge=0)
    frame_url: Optional[str] = Field(None, max_length=300)


class DetectionPatch(BaseModel):
    is_false_alarm: Optional[bool] = None
    # empty list clears a correction
    corrected_objects: Optional[list[str]] = None
    # true = a person checked it and the model was right; false = back to the review queue
    confirmed: Optional[bool] = None


class DetectionOut(_Out):
    id: str
    camera_id: str
    camera_name: Optional[str]
    objects: list[str]
    anomalies: list[str]
    alert_level: AlertLevel
    reasoning: str
    vehicle_count: Optional[int]
    model_used: Optional[str]
    processing_time_ms: int
    frame_url: Optional[str]
    is_false_alarm: bool
    corrected_objects: Optional[list[str]]
    reviewed_at: Optional[UtcDatetime] = None
    created_at: UtcDatetime


class DetectionPage(BaseModel):
    total: int
    detections: list[DetectionOut]


def frame_path(stored: Optional[str]) -> Optional[str]:
    """Stored values look like '/thumbnails/x.jpg' (legacy) or 'x.jpg'; expose the API route."""
    return f"/api/v1/frames/{os.path.basename(stored)}" if stored else None


# ── alerts ──────────────────────────────────────────────────────────────────

class BulkResolveIn(BaseModel):
    older_than_hours: int = Field(24, ge=0, le=24 * 365)


class BulkResolveOut(BaseModel):
    resolved: int


class AlertOut(_Out):
    id: str
    camera_id: str
    camera_name: Optional[str]
    detection_id: Optional[str]
    alert_level: AlertLevel
    message: str
    occurrences: int
    acknowledged: bool
    acknowledged_by: Optional[str]
    acknowledged_at: Optional[UtcDatetime]
    resolved: bool
    resolved_at: Optional[UtcDatetime]
    frame_url: Optional[str]
    last_seen_at: Optional[UtcDatetime]
    created_at: UtcDatetime


# ── analyzer settings ───────────────────────────────────────────────────────

class AnalyzerSettings(BaseModel):
    interval_sec: int = Field(15, ge=5, le=3600)
    conf_thresh: float = Field(0.35, ge=0.05, le=0.95)
    heavy_traffic_min: int = Field(28, ge=1, le=500)
    traffic_jam_min: int = Field(50, ge=1, le=1000)
    paused: bool = False
    # bumped by "Trigger now"; the edge runs immediately when it sees a newer value
    trigger_at: Optional[UtcDatetime] = None


class AnalyzerState(AnalyzerSettings):
    """Settings plus what the analyzer is doing right now (read-only, never stored)."""
    live_cameras: int = 0


class AnalyzerSettingsPatch(BaseModel):
    interval_sec: Optional[int] = Field(None, ge=5, le=3600)
    conf_thresh: Optional[float] = Field(None, ge=0.05, le=0.95)
    heavy_traffic_min: Optional[int] = Field(None, ge=1, le=500)
    traffic_jam_min: Optional[int] = Field(None, ge=1, le=1000)
    paused: Optional[bool] = None


# ── stats ───────────────────────────────────────────────────────────────────

class StatsOut(BaseModel):
    period_hours: int
    total_cameras: int
    active_cameras: int
    online_cameras: int
    detections: int
    alerts: int
    critical_alerts: int
    open_alerts: int
    false_alarms: int
    reviewed: int = 0
    # reviewed and judged correct as-is (not a false alarm, no label correction)
    confirmed: int = 0


class SeriesPoint(BaseModel):
    t: UtcDatetime
    detections: int
    alerts: int
    avg_vehicles: Optional[float]
    max_vehicles: Optional[int]
