from datetime import timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from ..db import get_db
from ..models import AlertLevel, Camera, Detection, utcnow
from ..schemas import DetectionIn, DetectionOut, DetectionPage, DetectionPatch
from ..security import Principal, get_principal, require_admin
from ..services import detection_out, ingest_detection, resolve_alert

router = APIRouter(prefix="/detections", tags=["detections"])


@router.get("", response_model=DetectionPage)
def list_detections(camera_id: Optional[str] = None, alert_level: Optional[AlertLevel] = None,
                    hours: Optional[int] = Query(None, ge=1, le=24 * 90),
                    flagged: Optional[bool] = Query(None, description="only yellow/red"),
                    reviewed: Optional[bool] = Query(None, description="checked by a person"),
                    limit: int = Query(50, ge=1, le=1000), offset: int = Query(0, ge=0),
                    db: Session = Depends(get_db), _: Principal = Depends(get_principal)):
    q = select(Detection)
    if camera_id:
        q = q.where(Detection.camera_id == camera_id)
    if alert_level:
        q = q.where(Detection.alert_level == alert_level)
    elif flagged:
        q = q.where(Detection.alert_level != AlertLevel.GREEN)
    if reviewed is not None:
        q = q.where(Detection.reviewed_at.is_not(None) if reviewed else Detection.reviewed_at.is_(None))
    if hours:
        q = q.where(Detection.created_at >= utcnow() - timedelta(hours=hours))
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.scalars(q.options(selectinload(Detection.camera))
                      .order_by(Detection.created_at.desc()).offset(offset).limit(limit))
    return DetectionPage(total=total or 0, detections=[detection_out(d) for d in rows])


@router.post("", response_model=DetectionOut, status_code=201)
def create_detection(body: DetectionIn, db: Session = Depends(get_db), _: Principal = Depends(get_principal)):
    cam = db.get(Camera, body.camera_id)
    if not cam:
        raise HTTPException(404, "Camera not found")
    return detection_out(ingest_detection(db, cam, body))


@router.patch("/{detection_id}", response_model=DetectionOut)
def update_detection(detection_id: str, body: DetectionPatch, db: Session = Depends(get_db),
                     p: Principal = Depends(require_admin)):
    d = db.get(Detection, detection_id)
    if not d:
        raise HTTPException(404, "Detection not found")
    changes = body.model_dump(exclude_unset=True)
    if "is_false_alarm" in changes:
        d.is_false_alarm = bool(body.is_false_alarm)
        # an alert opened by a false alarm is closed along with it
        if d.is_false_alarm and d.alert and not d.alert.resolved:
            resolve_alert(d.alert, by=p.name)
    if "corrected_objects" in changes:
        cleaned = [s.strip() for s in (body.corrected_objects or []) if s.strip()]
        d.corrected_objects = cleaned or None
    if "confirmed" in changes and not body.confirmed:
        d.reviewed_at = None
    elif changes:
        d.reviewed_at = d.reviewed_at or utcnow()
    db.commit()
    return detection_out(d)
