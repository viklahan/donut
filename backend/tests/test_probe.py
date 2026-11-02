import asyncio
import socket
import threading
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime

import httpx
import pytest

from app import probe

NOW = datetime(2026, 11, 1, 12, 0, 0)
JPEG = b"\xff\xd8\xff\xe0" + b"0" * 100
MASTER = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\nchunk.m3u8\n"
MEDIA = "#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:7.5,\nseg1.ts\n"


def _lm(age_sec):
    return format_datetime((NOW - timedelta(seconds=age_sec)).replace(tzinfo=timezone.utc), usegmt=True)


def routes(table):
    def handler(req):
        r = table.get(str(req.url))
        if r is None:
            return httpx.Response(404)
        return r() if callable(r) else r
    return httpx.MockTransport(handler)


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    probe._cache.clear()
    monkeypatch.setattr(probe, "utcnow", lambda: NOW)
    yield
    probe._transport = None


def run(stream, thumb=None, table=None):
    probe._transport = routes(table or {})
    return asyncio.run(probe.probe(stream, thumb, refresh=True))


def test_live_hls_with_fresh_thumb():
    out = run("https://cam/x/playlist.m3u8", "https://img/x.jpg", {
        "https://cam/x/playlist.m3u8": httpx.Response(200, text=MASTER,
                                                      headers={"content-type": "application/vnd.apple.mpegurl"}),
        "https://cam/x/chunk.m3u8": httpx.Response(200, text=MEDIA),
        "https://img/x.jpg": httpx.Response(200, content=JPEG,
                                            headers={"content-type": "image/jpeg", "last-modified": _lm(60)}),
    })
    assert out.verdict == "live"
    assert out.stream.kind == "hls" and out.stream.resolution == "1920x1080"
    assert out.thumbnail.age_sec == 60 and out.thumbnail.bytes == len(JPEG)


def test_old_thumb_is_stale():
    out = run("https://cam/p.m3u8", "https://img/x.jpg", {
        "https://cam/p.m3u8": httpx.Response(200, text=MEDIA),
        "https://img/x.jpg": httpx.Response(200, content=JPEG, headers={"last-modified": _lm(3 * 3600)}),
    })
    assert out.verdict == "stale" and "3 h old" in out.reason


def test_dead_stream_and_thumb_is_offline():
    out = run("https://cam/p.m3u8", "https://img/x.jpg", {})
    assert out.verdict == "offline"
    assert out.stream.http_status == 404 and out.thumbnail.ok is False


def test_dead_stream_fresh_thumb_is_stale():
    out = run("https://cam/p.m3u8", "https://img/x.jpg", {
        "https://img/x.jpg": httpx.Response(200, content=JPEG, headers={"last-modified": _lm(30)}),
    })
    assert out.verdict == "stale"


def test_ended_playlist_is_not_live():
    out = run("https://cam/p.m3u8", None, {
        "https://cam/p.m3u8": httpx.Response(200, text=MEDIA + "#EXT-X-ENDLIST\n")})
    assert out.verdict == "offline" and "ended" in out.stream.error


def test_html_is_not_a_playlist_or_image():
    out = run("https://cam/p.m3u8", "https://img/x.jpg", {
        "https://cam/p.m3u8": httpx.Response(200, text="<html>"),
        "https://img/x.jpg": httpx.Response(200, text="<html>", headers={"content-type": "text/html"}),
    })
    assert out.stream.error == "not an HLS playlist"
    assert out.thumbnail.ok is False


def test_timeout_does_not_leak_url():
    def boom():
        raise httpx.ConnectTimeout("https://user:secret@cam/p.m3u8")
    out = run("https://user:secret@cam/p.m3u8", None, {"https://user:secret@cam/p.m3u8": boom})
    assert out.stream.error == "timed out" and "secret" not in out.model_dump_json()


def test_unsupported_scheme():
    out = run("file:///etc/passwd")
    assert out.verdict == "offline" and out.stream.kind == "unknown"


def _rtsp_server(reply: bytes):
    srv = socket.socket()
    srv.bind(("127.0.0.1", 0))
    srv.listen(1)

    def serve():
        conn, _ = srv.accept()
        req = conn.recv(4096)
        serve.request = req
        conn.sendall(reply)
        conn.close()
        srv.close()
    t = threading.Thread(target=serve, daemon=True)
    t.start()
    return srv.getsockname()[1], serve, t


@pytest.mark.parametrize("reply,ok", [(b"RTSP/1.0 200 OK\r\nCSeq: 1\r\n\r\n", True),
                                      (b"RTSP/1.0 401 Unauthorized\r\n\r\n", True),
                                      (b"HTTP/1.1 400 Bad\r\n\r\n", False)])
def test_rtsp(reply, ok):
    port, serve, t = _rtsp_server(reply)
    out = run(f"rtsp://admin:pw@127.0.0.1:{port}/stream1")
    t.join(2)
    assert out.stream.kind == "rtsp" and out.stream.ok is ok
    assert b"pw" not in serve.request  # credentials stripped from the OPTIONS line


def test_rtsp_refused():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close()
    out = run(f"rtsp://127.0.0.1:{port}/x")
    assert out.verdict == "offline" and out.stream.error == "connection failed"


def test_cache_and_refresh():
    calls = []
    table = {"https://cam/p.m3u8": lambda: calls.append(1) or httpx.Response(200, text=MEDIA)}
    probe._transport = routes(table)
    asyncio.run(probe.probe("https://cam/p.m3u8"))
    asyncio.run(probe.probe("https://cam/p.m3u8"))
    assert len(calls) == 1
    asyncio.run(probe.probe("https://cam/p.m3u8", refresh=True))
    assert len(calls) == 2
