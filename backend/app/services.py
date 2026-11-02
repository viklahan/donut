"""Business logic shared by the routers."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from .config import get_settings
from .models import Alert, AlertLevel, Camera, Detection, Setting, utcnow
from .schemas import (AlertOut, AnalyzerSettings, AnalyzerSettingsPatch, CameraOut, DetectionIn,
                      DetectionOut, frame_path)

ANALYZER_KEY = "analyzer"


# ── cameras ─────────────────────────────────────────────────────────────────

def camera_status(c: Camera, now: Optional[datetime] = None) -> str:
    if not c.is_active:
        return "inactive"
    now = now or utcnow()
    fresh = timedelta(seconds=get_settings().offline_after_sec)
    if c.last_heartbeat and now - c.last_heartbeat < fresh:
        return "online"
    if c.last_error and c.last_seen_at and now - c.last_seen_at < fresh:
        return "error"
    return "offline"


def cameras_out(db: Session, cameras: list[Camera]) -> list[CameraOut]:
    """Annotate cameras with 24h counts, open alerts and latest frame in three grouped queries."""
    ids = [c.id for c in cameras]
    if not ids:
        return []
    since = utcnow() - timedelta(hours=24)
    counts = dict(db.execute(
        select(Detection.camera_id, func.count())
        .where(Detection.camera_id.in_(ids), Detection.created_at >= since)
        .group_by(Detection.camera_id)).all())
    open_alerts = dict(db.execute(
        select(Alert.camera_id, func.count())
        .where(Alert.camera_id.in_(ids), Alert.resolved.is_(False))
        .group_by(Alert.camera_id)).all())
    latest_ts = (select(Detection.camera_id, func.max(Detection.created_at).label("ts"))
                 .where(Detection.camera_id.in_(ids), Detection.created_at >= since)
                 .group_by(Detection.camera_id).subquery())
    latest = {row.camera_id: row for row in db.execute(
        select(Detection.camera_id, Detection.frame_url, Detection.vehicle_count)
        .join(latest_ts, and_(Detection.camera_id == latest_ts.c.camera_id,
                              Detection.created_at == latest_ts.c.ts))).all()}
    now = utcnow()
    out = []
    for c in cameras:
        lt = latest.get(c.id)
        out.append(CameraOut.model_validate({
            **{k: getattr(c, k) for k in ("id", "name", "rtsp_url", "description", "location", "is_active",
                                          "last_heartbeat", "last_seen_at", "last_error", "created_at")},
            "status": camera_status(c, now),
            "detection_count_24h": counts.get(c.id, 0),
            "open_alerts": open_alerts.get(c.id, 0),
            "latest_frame_url": frame_path(lt.frame_url) if lt else None,
            "latest_vehicle_count": lt.vehicle_count if lt else None,
        }))
    return out


# ── detections & alerts ─────────────────────────────────────────────────────

def detection_out(d: Detection) -> DetectionOut:
    return DetectionOut.model_validate({
        "id": d.id, "camera_id": d.camera_id, "camera_name": d.camera.name if d.camera else None,
        "objects": d.objects or [], "anomalies": d.anomalies or [], "alert_level": d.alert_level,
        "reasoning": d.reasoning or "", "vehicle_count": d.vehicle_count, "model_used": d.model_used,
        "processing_time_ms": d.processing_time_ms or 0, "frame_url": frame_path(d.frame_url),
        "is_false_alarm": bool(d.is_false_alarm), "corrected_objects": d.corrected_objects,
        "reviewed_at": d.reviewed_at, "created_at": d.created_at,
    })


def alert_out(a: Alert) -> AlertOut:
    return AlertOut.model_validate({
        "id": a.id, "camera_id": a.camera_id, "camera_name": a.camera.name if a.camera else None,
        "detection_id": a.detection_id, "alert_level": a.alert_level, "message": a.message or "",
        "occurrences": a.occurrences or 1, "acknowledged": bool(a.acknowledged),
        "acknowledged_by": a.acknowledged_by, "acknowledged_at": a.acknowledged_at,
        "resolved": bool(a.resolved), "resolved_at": a.resolved_at,
        "frame_url": frame_path(a.detection.frame_url) if a.detection else None,
        "last_seen_at": a.last_seen_at or a.created_at, "created_at": a.created_at,
    })


def ingest_detection(db: Session, cam: Camera, data: DetectionIn) -> Detection:
    now = utcnow()
    d = Detection(camera_id=cam.id, objects=data.objects, anomalies=data.anomalies,
                  alert_level=data.alert_level, reasoning=data.reasoning, vehicle_count=data.vehicle_count,
                  model_used=data.model_used, processing_time_ms=data.processing_time_ms,
                  frame_url=data.frame_url, created_at=now)
    db.add(d)
    db.flush()  # assigns d.id before an alert references it

    if data.alert_level in (AlertLevel.YELLOW, AlertLevel.RED):
        window = now - timedelta(minutes=get_settings().alert_dedupe_min)
        open_alert = db.scalar(
            select(Alert).where(Alert.camera_id == cam.id, Alert.alert_level == data.alert_level,
                                Alert.resolved.is_(False),
                                func.coalesce(Alert.last_seen_at, Alert.created_at) >= window)
            .order_by(Alert.created_at.desc()).limit(1))
        if open_alert:
            open_alert.occurrences = (open_alert.occurrences or 1) + 1
            open_alert.last_seen_at = now
            open_alert.message = data.reasoning
        else:
            db.add(Alert(camera_id=cam.id, detection_id=d.id, alert_level=data.alert_level,
                         message=data.reasoning, created_at=now, last_seen_at=now))

    cam.last_heartbeat = cam.last_seen_at = now
    cam.last_error = None
    db.commit()
    db.refresh(d)
    return d


def resolve_alert(a: Alert, by: Optional[str] = None) -> None:
    now = utcnow()
    if not a.acknowledged:
        a.acknowledged, a.acknowledged_at, a.acknowledged_by = True, now, by
    a.resolved, a.resolved_at = True, now


# ── analyzer settings ───────────────────────────────────────────────────────

def get_analyzer_settings(db: Session) -> AnalyzerSettings:
    row = db.get(Setting, ANALYZER_KEY)
    return AnalyzerSettings.model_validate(row.value if row else {})


def update_analyzer_settings(db: Session, patch: AnalyzerSettingsPatch | None = None,
                             trigger: bool = False) -> AnalyzerSettings:
    current = get_analyzer_settings(db)
    merged = current.model_copy(update=patch.model_dump(exclude_none=True) if patch else {})
    if trigger:
        merged.trigger_at = datetime.now(timezone.utc)
    if merged.traffic_jam_min <= merged.heavy_traffic_min:
        from fastapi import HTTPException
        raise HTTPException(422, "traffic_jam_min must be greater than heavy_traffic_min")
    row = db.get(Setting, ANALYZER_KEY)
    value = merged.model_dump(mode="json")
    if row:
        row.value = value
    else:
        db.add(Setting(key=ANALYZER_KEY, value=value))
    db.commit()
    return merged
