import asyncio

import httpx
import pytest

from app import live, probe

OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n"
ANSWER = "v=0\r\no=go2rtc 3 4 IN IP4 0.0.0.0\r\n"
CAM_URL = "rtsp://user:secret@10.0.0.9/rtsp/defaultPrimary-0"


@pytest.fixture(autouse=True)
def _reset():
    yield
    live._transport = None


def relay(log, put=200, post=(200, ANSWER)):
    def handler(req):
        log.append(req)
        if req.method == "PUT":
            return httpx.Response(put)
        return httpx.Response(post[0], text=post[1])
    return httpx.MockTransport(handler)


def test_registers_the_camera_then_forwards_the_offer():
    log = []
    live._transport = relay(log)
    assert asyncio.run(live.answer("abc", CAM_URL, OFFER)) == ANSWER
    put, post = log
    assert put.method == "PUT" and put.url.params["name"] == "cam-abc" and put.url.params["src"] == CAM_URL
    assert post.url.params["src"] == "cam-abc" and post.content.decode() == OFFER
    assert post.headers["content-type"] == "application/sdp"


@pytest.mark.parametrize("url", ["https://x/p.m3u8", "http://cam/snap.jpg"])
def test_hls_and_http_have_no_live_view(url):
    with pytest.raises(live.LiveError) as e:
        asyncio.run(live.answer("abc", url, OFFER))
    assert e.value.status == 409


def test_rejects_non_sdp():
    with pytest.raises(live.LiveError) as e:
        asyncio.run(live.answer("abc", CAM_URL, "hello"))
    assert e.value.status == 400


def test_relay_errors_never_echo_the_camera_url():
    live._transport = relay([], post=(500, f"can't open {CAM_URL}"))
    with pytest.raises(live.LiveError) as e:
        asyncio.run(live.answer("abc", CAM_URL, OFFER))
    assert e.value.status == 502 and "secret" not in str(e.value)


def test_relay_down_is_503():
    def boom(req):
        raise httpx.ConnectError("refused")
    live._transport = httpx.MockTransport(boom)
    with pytest.raises(live.LiveError) as e:
        asyncio.run(live.answer("abc", CAM_URL, OFFER))
    assert e.value.status == 503


def test_hls_timing_from_a_real_caltrans_shaped_playlist():
    # Shape of wzmedia.dot.ca.gov D6 5_Rte_269 chunklist, read 2026-11-01.
    pl = ("#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:12\n#EXT-X-MEDIA-SEQUENCE:33\n"
          "#EXTINF:7.604,\nm33.ts\n#EXTINF:11.294,\nm34.ts\n#EXTINF:11.299,\nm35.ts\n")
    assert probe.hls_timing(pl) == {"target_sec": 12, "segment_sec": 11.3,
                                    "delay_min_sec": 11.3, "delay_typical_sec": 36}


def test_hls_timing_without_tags_is_unknown():
    assert probe.hls_timing("#EXTM3U\n") == {"target_sec": None, "segment_sec": None,
                                             "delay_min_sec": None, "delay_typical_sec": None}
