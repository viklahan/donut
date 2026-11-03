"""Thin client for the Donut API."""
from __future__ import annotations

import logging
from typing import Any, Optional

import requests

log = logging.getLogger("edge.api")

DEFAULT_SETTINGS = {"interval_sec": 15, "conf_thresh": 0.35, "heavy_traffic_min": 28,
                    "traffic_jam_min": 50, "paused": False, "trigger_at": None}


class ApiClient:
    def __init__(self, base_url: str, api_key: str):
        self.base = f"{base_url}/api/v1"
        self.http = requests.Session()
        self.http.headers.update({"X-API-Key": api_key})
        self._settings = dict(DEFAULT_SETTINGS)

    def _req(self, method: str, path: str, **kw) -> Optional[requests.Response]:
        try:
            r = self.http.request(method, f"{self.base}{path}", timeout=kw.pop("timeout", 10), **kw)
            if r.status_code >= 400:
                log.warning("%s %s -> %s %s", method, path, r.status_code, r.text[:200])
            return r
        except requests.RequestException as e:
            log.warning("%s %s failed: %s", method, path, e)
            return None

    def settings(self) -> dict[str, Any]:
        """Latest analyzer settings; keeps the last good copy when the API is unreachable."""
        r = self._req("GET", "/settings", timeout=5)
        if r is not None and r.ok:
            self._settings = {**DEFAULT_SETTINGS, **r.json()}
        return self._settings

    def cameras(self) -> Optional[list[dict]]:
        r = self._req("GET", "/cameras", params={"active": "true"})
        return r.json() if r is not None and r.ok else None

    def post_detection(self, payload: dict) -> bool:
        r = self._req("POST", "/detections", json=payload, timeout=15)
        return r is not None and r.ok

    def put_now(self, camera_id: str, payload: dict) -> bool:
        r = self._req("PUT", f"/cameras/{camera_id}/now", json=payload, timeout=3)
        return r is not None and r.ok

    def report_status(self, camera_id: str, ok: bool, error: str | None = None) -> None:
        self._req("POST", f"/cameras/{camera_id}/status", json={"ok": ok, "error": error})
