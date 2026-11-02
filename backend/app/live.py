"""Live view: hand a browser's WebRTC offer to the go2rtc relay for one camera.

go2rtc (tools/go2rtc) listens on localhost only; the browser never talks to its API.
Donut registers the camera's RTSP URL as a relay stream named after the camera id
(an idempotent PUT, so URL edits take effect on the next view), then forwards the
SDP offer and returns go2rtc's answer. Media then flows browser <-> relay over UDP,
straight from the camera's H.264 with no transcoding.
"""
from __future__ import annotations

from typing import Optional
from urllib.parse import urlsplit

import httpx

from .config import get_settings

TIMEOUT_SEC = 8.0
MAX_SDP = 64 * 1024

_transport: Optional[httpx.AsyncBaseTransport] = None  # tests swap in a MockTransport


class LiveError(Exception):
    """A failure whose message is safe to show the user (never contains the camera URL)."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def supports_live(url: str) -> bool:
    return urlsplit(url).scheme.lower() in ("rtsp", "rtsps")


def stream_name(camera_id: str) -> str:
    return f"cam-{camera_id}"


async def answer(camera_id: str, camera_url: str, offer_sdp: str) -> str:
    if not supports_live(camera_url):
        raise LiveError(409, "Live view needs an RTSP camera. HLS sources like Caltrans are delayed by design.")
    if not offer_sdp.startswith("v=0") or len(offer_sdp) > MAX_SDP:
        raise LiveError(400, "Not a WebRTC offer")
    relay = get_settings().live_relay_url.rstrip("/")
    name = stream_name(camera_id)
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SEC, transport=_transport) as client:
            r = await client.put(f"{relay}/api/streams", params={"name": name, "src": camera_url})
            if r.status_code >= 400:
                raise LiveError(502, f"Live relay refused the camera (HTTP {r.status_code})")
            r = await client.post(f"{relay}/api/webrtc", params={"src": name}, content=offer_sdp,
                                  headers={"Content-Type": "application/sdp"})
    except httpx.HTTPError as e:
        raise LiveError(503, "Live relay isn't running") from e
    if r.status_code >= 400:
        # go2rtc puts the reason in the body (e.g. the camera refused RTSP); it can echo the
        # source URL, so report only the status.
        raise LiveError(502, f"Live relay couldn't open the camera (HTTP {r.status_code})")
    if not r.text.startswith("v=0"):
        raise LiveError(502, "Live relay returned no answer")
    return r.text
