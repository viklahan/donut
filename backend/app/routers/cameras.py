from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..models import Camera, utcnow
from .. import live as relay
from .. import now as latest
from .. import probe as prober
from ..schemas import CameraIn, CameraOut, CameraPatch, CameraStatusIn, LiveAnswer, LiveOffer, NowIn, NowOut, ProbeIn, ProbeOut
from ..security import Principal, get_principal, require_admin
from ..services import cameras_out

router = APIRouter(prefix="/cameras", tags=["cameras"])


def _get(db: Session, camera_id: str) -> Camera:
    c = db.get(Camera, camera_id)
    if not c:
        raise HTTPException(404, "Camera not found")
    return c


def _name_taken(db: Session, name: str, exclude_id: str | None = None) -> bool:
    q = select(Camera.id).where(Camera.name == name)
    if exclude_id:
        q = q.where(Camera.id != exclude_id)
    return db.scalar(q) is not None


@router.get("", response_model=list[CameraOut])
def list_cameras(active: bool | None = None, db: Session = Depends(get_db),
                 _: Principal = Depends(get_principal)):
    q = select(Camera).order_by(Camera.name)
    if active is not None:
        q = q.where(Camera.is_active.is_(active))
    return cameras_out(db, list(db.scalars(q)))


@router.post("/probe", response_model=ProbeOut)
async def probe_candidate(body: ProbeIn, _: Principal = Depends(require_admin)):
    """Check whether a stream (and optional snapshot URL) is live before adding it."""
    return await prober.probe(body.stream_url, body.thumb_url, body.refresh)


@router.get("/{camera_id}/probe", response_model=ProbeOut)
async def probe_camera(camera_id: str, refresh: bool = False, db: Session = Depends(get_db),
                       _: Principal = Depends(require_admin)):
    """Same check for an already registered camera's stream."""
    return await prober.probe(_get(db, camera_id).rtsp_url, None, refresh)


@router.post("/{camera_id}/live", response_model=LiveAnswer)
async def live_view(camera_id: str, body: LiveOffer, db: Session = Depends(get_db),
                    _: Principal = Depends(get_principal)):
    """Exchange a WebRTC offer for the camera's live stream (RTSP cameras only)."""
    c = _get(db, camera_id)
    try:
        return LiveAnswer(sdp=await relay.answer(c.id, c.rtsp_url, body.sdp))
    except relay.LiveError as e:
        raise HTTPException(e.status, str(e)) from e


@router.get("/{camera_id}", response_model=CameraOut)
def get_camera(camera_id: str, db: Session = Depends(get_db), _: Principal = Depends(get_principal)):
    return cameras_out(db, [_get(db, camera_id)])[0]


@router.post("", response_model=CameraOut, status_code=201)
def create_camera(body: CameraIn, db: Session = Depends(get_db), _: Principal = Depends(require_admin)):
    if _name_taken(db, body.name):
        raise HTTPException(409, "A camera with that name already exists")
    c = Camera(**body.model_dump())
    db.add(c)
    db.commit()
    return cameras_out(db, [c])[0]


@router.patch("/{camera_id}", response_model=CameraOut)
def update_camera(camera_id: str, body: CameraPatch, db: Session = Depends(get_db),
                  _: Principal = Depends(require_admin)):
    c = _get(db, camera_id)
    changes = body.model_dump(exclude_unset=True)
    if "name" in changes and _name_taken(db, changes["name"], camera_id):
        raise HTTPException(409, "A camera with that name already exists")
    for k, v in changes.items():
        setattr(c, k, v)
    if changes.get("rtsp_url") or changes.get("is_active") is False:
        c.last_error = None
    db.commit()
    return cameras_out(db, [c])[0]


@router.delete("/{camera_id}", status_code=204)
def delete_camera(camera_id: str, db: Session = Depends(get_db), _: Principal = Depends(require_admin)):
    """Deletes the camera and all of its detections and alerts."""
    db.delete(_get(db, camera_id))
    db.commit()
    latest.drop(camera_id)


@router.put("/{camera_id}/now", status_code=204)
def put_now(camera_id: str, body: NowIn, db: Session = Depends(get_db),
            _: Principal = Depends(get_principal)):
    """The analyzer's latest result for this camera (memory only, replaced every push)."""
    _get(db, camera_id)
    latest.put(camera_id, body.model_dump())


@router.get("/{camera_id}/now", response_model=NowOut)
def get_now(camera_id: str, _: Principal = Depends(get_principal)):
    d = latest.get(camera_id)
    if d is None:
        raise HTTPException(404, "No live analysis for this camera yet")
    return d


@router.post("/{camera_id}/status", status_code=204)
def report_status(camera_id: str, body: CameraStatusIn, db: Session = Depends(get_db),
                  _: Principal = Depends(get_principal)):
    """Edge reports a capture failure (or recovery) that produced no detection."""
    c = _get(db, camera_id)
    c.last_seen_at = utcnow()
    c.last_error = None if body.ok else (body.error or "capture failed")
    db.commit()
