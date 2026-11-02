"""Liveness probe for a camera before (or after) it is added.

Checks the stream (HLS playlist, plain HTTP, or an RTSP OPTIONS handshake) and,
when given, the still-image thumbnail's freshness via Last-Modified. Only
metadata is returned, never response bodies, and errors never echo the URL
(it may carry credentials).
"""
from __future__ import annotations

import asyncio
import re
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Optional
from urllib.parse import urljoin, urlsplit

import httpx

from .models import utcnow
from .schemas import ProbeOut, StreamProbe, ThumbProbe

TIMEOUT_SEC = 5.0
FRESH_SEC = 600          # snapshot newer than this counts as current
SLOW_MS = 3000           # stream answering slower than this is "stale"
MAX_PLAYLIST = 256 * 1024
MAX_IMAGE = 5 * 1024 * 1024
CACHE_TTL_SEC = 30
MAX_CONCURRENT = 8       # "Check all" fires ~60 probes; don't flood the uplink

_transport: Optional[httpx.AsyncBaseTransport] = None  # tests swap in a MockTransport
_cache: dict[tuple[str, Optional[str]], tuple[float, ProbeOut]] = {}
_sem: Optional[asyncio.Semaphore] = None
_RES = re.compile(r"RESOLUTION=(\d+x\d+)")
_TARGET = re.compile(r"#EXT-X-TARGETDURATION:(\d+)")
_EXTINF = re.compile(r"#EXTINF:([\d.]+)")


class ProbeError(Exception):
    """A failure whose message is safe to show the user."""


def _ms(t0: float) -> int:
    return int((time.monotonic() - t0) * 1000)


def _err(e: Exception) -> str:
    if isinstance(e, ProbeError):
        return str(e)
    if isinstance(e, (httpx.TimeoutException, asyncio.TimeoutError)):
        return "timed out"
    if isinstance(e, httpx.ConnectError | ConnectionError | OSError):
        return "connection failed"
    if isinstance(e, httpx.TooManyRedirects):
        return "too many redirects"
    if isinstance(e, httpx.HTTPError):
        return "request failed"
    return type(e).__name__


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=TIMEOUT_SEC, follow_redirects=True, max_redirects=3,
                             transport=_transport, headers={"User-Agent": "Donut-probe/1"})


async def _read(r: httpx.Response, cap: int) -> bytes:
    buf = bytearray()
    async for chunk in r.aiter_bytes():
        buf += chunk
        if len(buf) >= cap:
            break
    return bytes(buf[:cap])


def hls_timing(media_playlist: str) -> dict:
    """Delay a viewer must accept on this HLS stream, from the playlist alone."""
    t = _TARGET.search(media_playlist)
    segs = [float(x) for x in _EXTINF.findall(media_playlist)]
    target = int(t.group(1)) if t else None
    last = round(segs[-1], 1) if segs else None
    return {"target_sec": target, "segment_sec": last, "delay_min_sec": last,
            "delay_typical_sec": 3 * target if target else None}


# ── stream ──────────────────────────────────────────────────────────────────

async def _probe_http(client: httpx.AsyncClient, url: str) -> StreamProbe:
    t0 = time.monotonic()
    kind = "hls" if urlsplit(url).path.lower().endswith(".m3u8") else "http"
    try:
        async with client.stream("GET", url) as r:
            status = r.status_code
            ctype = r.headers.get("content-type", "").lower()
            if status >= 400:
                return StreamProbe(ok=False, kind=kind, latency_ms=_ms(t0), http_status=status,
                                   error=f"HTTP {status}")
            if "mpegurl" in ctype:
                kind = "hls"
            if kind == "http":
                # Non-HLS HTTP stream (MJPEG, snapshot, ...): first bytes arriving is enough.
                async for chunk in r.aiter_bytes():
                    if chunk:
                        break
                else:
                    raise ProbeError("empty response")
                return StreamProbe(ok=True, kind="http", latency_ms=_ms(t0), http_status=status)
            body = (await _read(r, MAX_PLAYLIST)).decode("utf-8", "replace")
            base = str(r.url)
        res = None
        if not body.lstrip().startswith("#EXTM3U"):
            raise ProbeError("not an HLS playlist")
        if "#EXT-X-STREAM-INF" in body:  # master playlist: check the first variant
            m = _RES.search(body)
            res = m.group(1) if m else None
            variant = next((ln.strip() for ln in body.splitlines()
                            if ln.strip() and not ln.startswith("#")), None)
            if not variant:
                raise ProbeError("master playlist has no variants")
            r2 = await client.get(urljoin(base, variant))
            if r2.status_code >= 400:
                return StreamProbe(ok=False, kind="hls", latency_ms=_ms(t0), http_status=r2.status_code,
                                   resolution=res, error=f"variant playlist HTTP {r2.status_code}")
            body = r2.text[:MAX_PLAYLIST]
        if "#EXTINF" not in body:
            raise ProbeError("playlist has no segments")
        if "#EXT-X-ENDLIST" in body:
            raise ProbeError("playlist has ended (not a live stream)")
        return StreamProbe(ok=True, kind="hls", latency_ms=_ms(t0), http_status=status, resolution=res,
                           **hls_timing(body))
    except Exception as e:  # noqa: BLE001 - every failure is a probe result, not a 500
        return StreamProbe(ok=False, kind=kind, latency_ms=_ms(t0), error=_err(e))


async def _probe_rtsp(url: str) -> StreamProbe:
    """TCP connect + RTSP OPTIONS. 401 still proves a camera is answering."""
    t0 = time.monotonic()
    u = urlsplit(url)
    writer = None
    try:
        if not u.hostname:
            raise ProbeError("no host in URL")
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(u.hostname, u.port or 554), TIMEOUT_SEC)
        target = url.replace(f"{u.username}:{u.password}@", "", 1) if u.password else url
        writer.write(f"OPTIONS {target} RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: Donut-probe/1\r\n\r\n".encode())
        await writer.drain()
        line = (await asyncio.wait_for(reader.readline(), TIMEOUT_SEC)).decode("latin-1").strip()
        parts = line.split()
        if len(parts) < 2 or not parts[0].startswith("RTSP/") or not parts[1].isdigit():
            raise ProbeError("not an RTSP server")
        code = int(parts[1])
        ok = code < 400 or code == 401
        return StreamProbe(ok=ok, kind="rtsp", latency_ms=_ms(t0), http_status=code,
                           error=None if ok else f"RTSP {code}")
    except Exception as e:  # noqa: BLE001
        return StreamProbe(ok=False, kind="rtsp", latency_ms=_ms(t0), error=_err(e))
    finally:
        if writer:
            writer.close()


async def probe_stream(client: httpx.AsyncClient, url: str) -> StreamProbe:
    scheme = urlsplit(url).scheme.lower()
    if scheme in ("http", "https"):
        return await _probe_http(client, url)
    if scheme == "rtsp":
        return await _probe_rtsp(url)
    return StreamProbe(ok=False, kind="unknown", error=f"unsupported scheme '{scheme or 'none'}'")


# ── thumbnail ───────────────────────────────────────────────────────────────

async def probe_thumb(client: httpx.AsyncClient, url: str, now: datetime) -> ThumbProbe:
    t0 = time.monotonic()
    if urlsplit(url).scheme.lower() not in ("http", "https"):
        return ThumbProbe(ok=False, error="thumbnail must be http(s)")
    try:
        async with client.stream("GET", url) as r:
            ctype = r.headers.get("content-type", "").split(";")[0].strip().lower() or None
            if r.status_code >= 400:
                return ThumbProbe(ok=False, latency_ms=_ms(t0), http_status=r.status_code,
                                  content_type=ctype, error=f"HTTP {r.status_code}")
            data = await _read(r, MAX_IMAGE)
            lm = r.headers.get("last-modified")
        last = age = None
        if lm:
            try:
                last = parsedate_to_datetime(lm).astimezone(timezone.utc).replace(tzinfo=None)
                age = max(0, int((now - last).total_seconds()))
            except (TypeError, ValueError):
                pass
        is_img = (ctype or "").startswith("image/") or data[:3] == b"\xff\xd8\xff" or data[:4] == b"\x89PNG"
        return ThumbProbe(ok=is_img and len(data) > 0, latency_ms=_ms(t0), http_status=r.status_code,
                          content_type=ctype, bytes=len(data), last_modified=last, age_sec=age,
                          error=None if is_img and data else "response is not an image")
    except Exception as e:  # noqa: BLE001
        return ThumbProbe(ok=False, latency_ms=_ms(t0), error=_err(e))


# ── verdict ─────────────────────────────────────────────────────────────────

def _mins(sec: int) -> str:
    return f"{sec // 60} min" if sec < 7200 else f"{sec // 3600} h"


def verdict(s: StreamProbe, t: Optional[ThumbProbe]) -> tuple[str, str]:
    thumb_fresh = t is not None and t.ok and (t.age_sec is None or t.age_sec <= FRESH_SEC)
    if s.ok:
        if s.latency_ms is not None and s.latency_ms > SLOW_MS:
            return "stale", f"Stream is responding slowly ({s.latency_ms} ms)"
        if t is None or thumb_fresh:
            return "live", "Stream is responding" + (" and the snapshot is current" if t else "")
        if not t.ok:
            return "stale", f"Stream is responding but the snapshot failed ({t.error})"
        return "stale", f"Stream is responding but the snapshot is {_mins(t.age_sec)} old"
    if thumb_fresh:
        return "stale", f"Snapshot is updating but the stream isn't responding ({s.error})"
    return "offline", f"Stream isn't responding ({s.error})"


async def probe(stream_url: str, thumb_url: Optional[str] = None, refresh: bool = False) -> ProbeOut:
    global _sem
    key = (stream_url, thumb_url)
    hit = _cache.get(key)
    if hit and not refresh and time.monotonic() - hit[0] < CACHE_TTL_SEC:
        return hit[1]
    if _sem is None:
        _sem = asyncio.Semaphore(MAX_CONCURRENT)
    async with _sem:
        now = utcnow()
        async with _client() as client:
            if thumb_url:
                s, t = await asyncio.gather(probe_stream(client, stream_url), probe_thumb(client, thumb_url, now))
            else:
                s, t = await probe_stream(client, stream_url), None
    v, why = verdict(s, t)
    out = ProbeOut(verdict=v, reason=why, checked_at=now, stream=s, thumbnail=t)
    if len(_cache) > 500:
        _cache.clear()
    _cache[key] = (time.monotonic(), out)
    return out
