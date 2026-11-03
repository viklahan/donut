"""Analyzer settings, stats, and frame images."""
import re
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..models import Alert, AlertLevel, Camera, Detection, utcnow
from .. import now as latest
from ..schemas import AnalyzerSettings, AnalyzerSettingsPatch, AnalyzerState, SeriesPoint, StatsOut
from ..security import Principal, get_principal, require_admin
from ..services import camera_status, get_analyzer_settings, update_analyzer_settings

router = APIRouter(tags=["system"])

_FRAME_NAME = re.compile(r"^[\w.-]+\.jpg$")


def _state(s: AnalyzerSettings) -> AnalyzerState:
    return AnalyzerState(**s.model_dump(), live_cameras=latest.live_count())


@router.get("/settings", response_model=AnalyzerState)
def read_settings(db: Session = Depends(get_db), _: Principal = Depends(get_principal)):
    return _state(get_analyzer_settings(db))


@router.patch("/settings", response_model=AnalyzerState)
def patch_settings(body: AnalyzerSettingsPatch, db: Session = Depends(get_db),
                   _: Principal = Depends(require_admin)):
    return _state(update_analyzer_settings(db, body))


@router.post("/settings/trigger", response_model=AnalyzerState)
def trigger_now(db: Session = Depends(get_db), _: Principal = Depends(require_admin)):
    """Ask the edge to analyse every active camera immediately."""
    return _state(update_analyzer_settings(db, trigger=True))


@router.get("/stats", response_model=StatsOut)
def stats(hours: int = Query(24, ge=1, le=24 * 90), db: Session = Depends(get_db),
          _: Principal = Depends(get_principal)):
    since = utcnow() - timedelta(hours=hours)
    cams = list(db.scalars(select(Camera)))
    count = lambda q: db.scalar(q) or 0
    return StatsOut(
        period_hours=hours,
        total_cameras=len(cams),
        active_cameras=sum(c.is_active for c in cams),
        online_cameras=sum(camera_status(c) == "online" for c in cams),
        detections=count(select(func.count(Detection.id)).where(Detection.created_at >= since)),
        alerts=count(select(func.count(Alert.id)).where(Alert.created_at >= since)),
        critical_alerts=count(select(func.count(Alert.id)).where(
            Alert.created_at >= since, Alert.alert_level == AlertLevel.RED)),
        open_alerts=count(select(func.count(Alert.id)).where(Alert.resolved.is_(False))),
        false_alarms=count(select(func.count(Detection.id)).where(
            Detection.created_at >= since, Detection.is_false_alarm.is_(True))),
        reviewed=count(select(func.count(Detection.id)).where(
            Detection.created_at >= since, Detection.reviewed_at.is_not(None))),
        confirmed=count(select(func.count(Detection.id)).where(
            Detection.created_at >= since, Detection.reviewed_at.is_not(None),
            Detection.is_false_alarm.is_(False), Detection.corrected_objects.is_(None))),
    )


@router.get("/stats/series", response_model=list[SeriesPoint])
def stats_series(hours: int = Query(24, ge=1, le=24 * 14), bucket_min: int = Query(60, ge=5, le=1440),
                 camera_id: str | None = None, db: Session = Depends(get_db),
                 _: Principal = Depends(get_principal)):
    """Time-bucketed detection volume and vehicle counts, oldest bucket first."""
    now = utcnow()
    step = timedelta(minutes=bucket_min)
    epoch = datetime(1970, 1, 1)
    start = epoch + ((now - timedelta(hours=hours) - epoch) // step) * step  # align to bucket edges
    q = select(Detection.created_at, Detection.vehicle_count, Detection.alert_level).where(
        Detection.created_at >= start)
    if camera_id:
        q = q.where(Detection.camera_id == camera_id)
    n = int((now - start) / step) + 1
    buckets = [{"det": 0, "alerts": 0, "veh": []} for _ in range(n)]
    for ts, veh, level in db.execute(q):
        b = buckets[min(int((ts - start) / step), n - 1)]
        b["det"] += 1
        b["alerts"] += level != AlertLevel.GREEN
        if veh is not None:
            b["veh"].append(veh)
    return [SeriesPoint(t=start + i * step, detections=b["det"], alerts=b["alerts"],
                        avg_vehicles=round(sum(b["veh"]) / len(b["veh"]), 1) if b["veh"] else None,
                        max_vehicles=max(b["veh"]) if b["veh"] else None)
            for i, b in enumerate(buckets)]


@router.get("/frames/{name}")
def frame(name: str, _: Principal = Depends(get_principal)):
    if not _FRAME_NAME.match(name):
        raise HTTPException(400, "Bad frame name")
    path = get_settings().thumb_dir / name
    if not path.is_file():
        raise HTTPException(404, "Frame expired or not found")
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})
