import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from donut_edge.capture import analysis_size, is_live_url  # noqa: E402
from donut_edge.rules import Box  # noqa: E402
from donut_edge.runner import box_payload, should_persist  # noqa: E402


def test_store_at_interval_or_when_worse():
    assert should_persist(now=100, last_persist=float("-inf"), interval=15, level="green", last_level="green")
    assert not should_persist(now=105, last_persist=100, interval=15, level="green", last_level="green")
    assert should_persist(now=115, last_persist=100, interval=15, level="green", last_level="green")
    # escalation is stored at once; de-escalation waits for the interval
    assert should_persist(now=101, last_persist=100, interval=15, level="red", last_level="yellow")
    assert not should_persist(now=101, last_persist=100, interval=15, level="green", last_level="red")
    assert should_persist(now=101, last_persist=100, interval=15, level="green", last_level="green", forced=True)


def test_boxes_are_fractions_of_the_frame():
    b = Box(2, "car", 0.91234, 72, 128, 360, 640, "red")
    assert box_payload([b], 720, 1280) == [["red car", 0.912, 0.1, 0.1, 0.5, 0.5]]
    assert len(box_payload([b] * 500, 720, 1280)) == 300


def test_analysis_size_keeps_aspect_and_even_dims():
    assert analysis_size(2160, 3840, 1280) == (720, 1280)
    assert analysis_size(1920, 1080, 1280) == (1280, 720)
    assert analysis_size(640, 360, 1280) == (640, 360)  # never upscales
    assert analysis_size(1001, 3001, 1280) == (426, 1280)


def test_only_rtsp_is_held_open():
    assert is_live_url("rtsp://10.0.0.1/s") and is_live_url("RTSPS://x/y")
    assert not is_live_url("https://wzmedia.dot.ca.gov/D6/x.stream/playlist.m3u8")
