import os
import tempfile
from pathlib import Path

_tmp = tempfile.mkdtemp()
os.environ["DATABASE_URL"] = f"sqlite:///{_tmp}/test.db"
os.environ["DONUT_THUMB_DIR"] = _tmp
os.environ["DONUT_DASHBOARD_DIR"] = f"{_tmp}/nodash"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402
from app.models import APIKey, User  # noqa: E402
from app.security import hash_password, hash_token, new_api_key  # noqa: E402

API = "/api/v1"
DEVICE_KEY = new_api_key()


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as c:  # runs lifespan -> init_db
        with SessionLocal() as db:
            db.add(User(email="ops@example.com", password_hash=hash_password("correct horse")))
            db.add(APIKey(name="edge", key_hash=hash_token(DEVICE_KEY), key_prefix=DEVICE_KEY[:8]))
            db.commit()
        yield c


@pytest.fixture(scope="module")
def user(client):
    r = client.post(f"{API}/auth/login", json={"email": "OPS@example.com", "password": "correct horse"})
    assert r.status_code == 200, r.text
    return client  # cookie jar now holds the session


def dev():
    return {"X-API-Key": DEVICE_KEY}


def test_health_is_public(client):
    assert client.get("/health").json()["status"] == "ok"


def test_requires_auth(client):
    assert client.get(f"{API}/cameras").status_code == 401
    assert client.get(f"{API}/cameras", headers={"X-API-Key": "nope"}).status_code == 401


def test_bad_login(client):
    r = client.post(f"{API}/auth/login", json={"email": "ops@example.com", "password": "wrong"})
    assert r.status_code == 401


def test_device_cannot_bulk_resolve(client):
    r = client.post(f"{API}/alerts/resolve-stale", json={"older_than_hours": 0}, headers=dev())
    assert r.status_code == 403


def test_device_cannot_mutate(client):
    r = client.post(f"{API}/cameras", json={"name": "x", "rtsp_url": "rtsp://x"}, headers=dev())
    assert r.status_code == 403


def test_camera_detection_alert_flow(user):
    cam = user.post(f"{API}/cameras", json={"name": "cam1", "rtsp_url": "rtsp://a/b"}).json()
    assert cam["status"] == "offline"
    assert user.post(f"{API}/cameras", json={"name": "cam1", "rtsp_url": "rtsp://c"}).status_code == 409

    body = {"camera_id": cam["id"], "alert_level": "red", "objects": ["person"], "vehicle_count": 3,
            "anomalies": ["1 pedestrian"], "reasoning": "3 vehicles", "frame_url": "/thumbnails/a.jpg"}
    d1 = user.post(f"{API}/detections", json=body, headers=dev()).json()
    assert d1["created_at"].endswith("Z")
    assert d1["frame_url"] == "/api/v1/frames/a.jpg"
    user.post(f"{API}/detections", json=body, headers=dev())  # repeat -> folded into same alert

    alerts = user.get(f"{API}/alerts", params={"resolved": False}).json()
    assert len(alerts) == 1
    a = alerts[0]
    assert a["detection_id"] == d1["id"]  # regression: used to be NULL
    assert a["occurrences"] == 2
    assert a["camera_name"] == "cam1"

    cams = user.get(f"{API}/cameras").json()
    c = next(c for c in cams if c["id"] == cam["id"])
    assert c["status"] == "online" and c["detection_count_24h"] == 2 and c["open_alerts"] == 1
    assert c["latest_vehicle_count"] == 3

    # marking the opening detection a false alarm resolves its alert
    r = user.patch(f"{API}/detections/{d1['id']}", json={"is_false_alarm": True})
    assert r.json()["is_false_alarm"] is True
    assert user.get(f"{API}/alerts", params={"resolved": False}).json() == []

    r = user.patch(f"{API}/detections/{d1['id']}", json={"corrected_objects": [" car ", ""]})
    assert r.json()["corrected_objects"] == ["car"]
    r = user.patch(f"{API}/detections/{d1['id']}", json={"corrected_objects": []})
    assert r.json()["corrected_objects"] is None


def test_invalid_level_is_422(user):
    cam = user.post(f"{API}/cameras", json={"name": "cam2", "rtsp_url": "rtsp://x"}).json()
    r = user.post(f"{API}/detections", json={"camera_id": cam["id"], "alert_level": "purple"}, headers=dev())
    assert r.status_code == 422


def test_camera_status_report(user):
    cam = user.post(f"{API}/cameras", json={"name": "cam3", "rtsp_url": "rtsp://x"}).json()
    r = user.post(f"{API}/cameras/{cam['id']}/status", json={"ok": False, "error": "timeout"}, headers=dev())
    assert r.status_code == 204
    c = user.get(f"{API}/cameras/{cam['id']}").json()
    assert c["status"] == "error" and c["last_error"] == "timeout"


def test_settings_and_trigger(user):
    s = user.get(f"{API}/settings", headers=dev()).json()
    assert s["interval_sec"] == 15 and s["trigger_at"] is None and s["live_cameras"] == 0
    s = user.patch(f"{API}/settings", json={"interval_sec": 30, "paused": True}).json()
    assert s["interval_sec"] == 30 and s["paused"] is True
    assert user.patch(f"{API}/settings", json={"heavy_traffic_min": 80}).status_code == 422
    t = user.post(f"{API}/settings/trigger").json()["trigger_at"]
    assert t.endswith("Z") and "+00:00" not in t


def test_stats(user):
    s = user.get(f"{API}/stats").json()
    assert s["detections"] >= 2 and s["total_cameras"] >= 1
    series = user.get(f"{API}/stats/series", params={"hours": 6, "bucket_min": 30}).json()
    assert sum(p["detections"] for p in series) >= 2
    assert series[-1]["max_vehicles"] == 3


def test_frames(user):
    Path(os.environ["DONUT_THUMB_DIR"], "x_green.jpg").write_bytes(b"\xff\xd8jpeg")
    assert user.get(f"{API}/frames/x_green.jpg").status_code == 200
    assert user.get(f"{API}/frames/..%2F.env").status_code in (400, 404)
    assert user.get(f"{API}/frames/missing.jpg").status_code == 404


def test_review_flow_and_stale_alerts(user):
    cam = user.post(f"{API}/cameras", json={"name": "cam-review", "rtsp_url": "rtsp://r"}).json()
    body = {"camera_id": cam["id"], "alert_level": "yellow", "objects": ["car"], "vehicle_count": 30}
    d = user.post(f"{API}/detections", json=body, headers=dev()).json()
    assert d["reviewed_at"] is None

    q = {"camera_id": cam["id"], "flagged": True, "reviewed": False}
    assert user.get(f"{API}/detections", params=q).json()["total"] == 1
    r = user.patch(f"{API}/detections/{d['id']}", json={"confirmed": True}).json()
    assert r["reviewed_at"] and r["reviewed_at"].endswith("Z")
    assert user.get(f"{API}/detections", params=q).json()["total"] == 0
    s = user.get(f"{API}/stats").json()
    assert s["reviewed"] >= 1 and s["confirmed"] >= 1
    r = user.patch(f"{API}/detections/{d['id']}", json={"confirmed": False}).json()
    assert r["reviewed_at"] is None

    # stale bulk-resolve: a fresh alert survives a 1h cutoff, goes with a 0h cutoff
    assert user.post(f"{API}/alerts/resolve-stale", json={"older_than_hours": 1}).json()["resolved"] == 0
    assert user.post(f"{API}/alerts/resolve-stale", json={"older_than_hours": 0}).json()["resolved"] >= 1
    assert user.get(f"{API}/alerts", params={"resolved": False}).json() == []


def test_logout(user):
    assert user.post(f"{API}/auth/logout").status_code == 204
    assert user.get(f"{API}/auth/me").status_code == 401


def test_probe_endpoints(user, client):
    import httpx
    from app import probe
    probe._cache.clear()
    user.post(f"{API}/auth/login", json={"email": "ops@example.com", "password": "correct horse"})  # after test_logout
    probe._transport = httpx.MockTransport(lambda req: httpx.Response(
        200, text="#EXTM3U\n#EXTINF:5,\na.ts\n", headers={"content-type": "application/vnd.apple.mpegurl"}))
    try:
        r = user.post(f"{API}/cameras/probe", json={"stream_url": "https://x/p.m3u8"})
        assert r.status_code == 200, r.text
        assert r.json()["verdict"] == "live" and r.json()["checked_at"].endswith("Z")
        assert client.post(f"{API}/cameras/probe", json={"stream_url": "https://x/p.m3u8"},
                           headers=dev()).status_code == 403
        cam = user.post(f"{API}/cameras", json={"name": "cam-probe", "rtsp_url": "https://x/p.m3u8"}).json()
        assert user.get(f"{API}/cameras/{cam['id']}/probe").json()["stream"]["kind"] == "hls"
        assert user.get(f"{API}/cameras/nope/probe").status_code == 404
    finally:
        probe._transport = None


def test_live_endpoint(user, client):
    import httpx
    from app import live
    user.post(f"{API}/auth/login", json={"email": "ops@example.com", "password": "correct horse"})
    hls = user.post(f"{API}/cameras", json={"name": "cam-live-hls", "rtsp_url": "https://x/live.m3u8"}).json()
    rtsp = user.post(f"{API}/cameras", json={"name": "cam-live-rtsp", "rtsp_url": "rtsp://10.0.0.9/s"}).json()
    offer = {"sdp": "v=0\r\n"}
    assert user.post(f"{API}/cameras/nope/live", json=offer).status_code == 404
    assert user.post(f"{API}/cameras/{hls['id']}/live", json=offer).status_code == 409
    live._transport = httpx.MockTransport(lambda req: httpx.Response(200, text="v=0\r\nanswer"))
    try:
        r = user.post(f"{API}/cameras/{rtsp['id']}/live", json=offer)
        assert r.status_code == 200 and r.json()["sdp"].startswith("v=0"), r.text
        user.post(f"{API}/auth/logout")
        assert user.post(f"{API}/cameras/{rtsp['id']}/live", json=offer).status_code == 401
    finally:
        live._transport = None
        user.post(f"{API}/auth/login", json={"email": "ops@example.com", "password": "correct horse"})


def test_now_state(user):
    user.post(f"{API}/auth/login", json={"email": "ops@example.com", "password": "correct horse"})
    cam = user.post(f"{API}/cameras", json={"name": "cam-now", "rtsp_url": "rtsp://10.0.0.8/s"}).json()
    assert user.get(f"{API}/cameras/{cam['id']}/now").status_code == 404
    from datetime import datetime, timezone
    body = {"analyzed_at": datetime.now(timezone.utc).isoformat(), "alert_level": "yellow", "vehicle_count": 3,
            "reasoning": "3 vehicles", "objects": ["car"], "processing_time_ms": 33, "frame_width": 720,
            "frame_height": 1280, "boxes": [["car", 0.9, 0.1, 0.2, 0.3, 0.4]], "live": True}
    assert user.put(f"{API}/cameras/{cam['id']}/now", json=body).status_code == 204
    got = user.get(f"{API}/cameras/{cam['id']}/now").json()
    assert got["vehicle_count"] == 3 and got["boxes"][0][0] == "car" and 0 <= got["age_ms"] < 5000
    assert user.get(f"{API}/settings").json()["live_cameras"] == 1
    from datetime import timedelta
    stale = (datetime.now(timezone.utc) - timedelta(seconds=10)).isoformat()
    user.put(f"{API}/cameras/{cam['id']}/now", json={**body, "analyzed_at": stale})
    assert user.get(f"{API}/settings").json()["live_cameras"] == 0  # a stale frame is not live
    user.put(f"{API}/cameras/{cam['id']}/now", json={**body, "live": False})
    assert user.get(f"{API}/settings").json()["live_cameras"] == 0  # fresh one-shot grab is not live
    assert user.put(f"{API}/cameras/nope/now", json=body).status_code == 404
    assert user.put(f"{API}/cameras/{cam['id']}/now", json={**body, "vehicle_count": -1}).status_code == 422
    user.delete(f"{API}/cameras/{cam['id']}")
    assert user.get(f"{API}/cameras/{cam['id']}/now").status_code == 404
