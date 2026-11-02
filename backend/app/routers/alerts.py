from datetime import timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session, selectinload

from ..db import get_db
from ..models import Alert, utcnow
from ..schemas import AlertOut, BulkResolveIn, BulkResolveOut
from ..security import Principal, get_principal, require_admin
from ..services import alert_out, resolve_alert

router = APIRouter(prefix="/alerts", tags=["alerts"])


def _get(db: Session, alert_id: str) -> Alert:
    a = db.get(Alert, alert_id)
    if not a:
        raise HTTPException(404, "Alert not found")
    return a


@router.get("", response_model=list[AlertOut])
def list_alerts(resolved: Optional[bool] = None, camera_id: Optional[str] = None,
                limit: int = Query(100, ge=1, le=1000), db: Session = Depends(get_db),
                _: Principal = Depends(get_principal)):
    q = select(Alert).options(selectinload(Alert.camera), selectinload(Alert.detection))
    if resolved is not None:
        q = q.where(Alert.resolved.is_(resolved))
    if camera_id:
        q = q.where(Alert.camera_id == camera_id)
    return [alert_out(a) for a in db.scalars(q.order_by(Alert.created_at.desc()).limit(limit))]


@router.post("/resolve-stale", response_model=BulkResolveOut)
def resolve_stale(body: BulkResolveIn, db: Session = Depends(get_db), p: Principal = Depends(require_admin)):
    """Close every open alert that has not fired again in `older_than_hours`."""
    now = utcnow()
    cutoff = now - timedelta(hours=body.older_than_hours)
    seen = Alert.last_seen_at
    stale = (Alert.resolved.is_(False),
             or_(seen < cutoff, (seen.is_(None)) & (Alert.created_at < cutoff)))
    db.execute(update(Alert).where(*stale, Alert.acknowledged.is_(False))
               .values(acknowledged=True, acknowledged_at=now, acknowledged_by=p.name))
    n = db.execute(update(Alert).where(*stale).values(resolved=True, resolved_at=now)).rowcount
    db.commit()
    return BulkResolveOut(resolved=n or 0)


@router.post("/{alert_id}/acknowledge", response_model=AlertOut)
def acknowledge(alert_id: str, db: Session = Depends(get_db), p: Principal = Depends(require_admin)):
    a = _get(db, alert_id)
    if not a.acknowledged:
        a.acknowledged, a.acknowledged_at, a.acknowledged_by = True, utcnow(), p.name
        db.commit()
    return alert_out(a)


@router.post("/{alert_id}/resolve", response_model=AlertOut)
def resolve(alert_id: str, db: Session = Depends(get_db), p: Principal = Depends(require_admin)):
    a = _get(db, alert_id)
    if not a.resolved:
        resolve_alert(a, by=p.name)
        db.commit()
    return alert_out(a)
