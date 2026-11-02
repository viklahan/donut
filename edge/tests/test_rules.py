import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from donut_edge.colors import get_vehicle_color  # noqa: E402
from donut_edge.rules import Box, evaluate, new_history  # noqa: E402
from donut_edge.storage import prune_training, save_thumbnail, save_training_frame  # noqa: E402


def car(color="blue"):
    return Box(2, "car", 0.9, 0, 0, 10, 10, color)


def test_green_when_quiet():
    v = evaluate([car(), car("red")], new_history(), heavy_min=5, jam_min=10)
    assert v.level == "green" and v.vehicle_count == 2 and v.anomalies == []
    assert v.objects == ["blue car", "red car"]
    assert v.reasoning.startswith("2 vehicles")


def test_pedestrian_is_red():
    v = evaluate([Box(0, "person", 0.8, 0, 0, 5, 5)], new_history(), 5, 10)
    assert v.level == "red" and "pedestrian" in v.anomalies[0]


def test_heavy_and_jam():
    assert evaluate([car()] * 5, new_history(), 5, 10).level == "yellow"
    assert evaluate([car()] * 10, new_history(), 5, 10).level == "red"


def test_sustained_congestion_uses_history():
    h = new_history()
    for n in (9, 9):
        evaluate([car()] * n, h, 8, 20)
    v = evaluate([car()] * 7, h, 8, 20)  # 7 < heavy but avg(9,9,7)=8.3 >= 8
    assert v.level == "yellow" and "sustained" in v.anomalies[0]


def test_colors():
    red = np.zeros((40, 40, 3), np.uint8)
    red[:] = (0, 0, 200)
    assert get_vehicle_color(red) == "red"
    assert get_vehicle_color(np.zeros((40, 40, 3), np.uint8)) == "black"
    assert get_vehicle_color(np.zeros((5, 5, 3), np.uint8)) == ""


def test_storage(tmp_path):
    frame = np.zeros((720, 1920, 3), np.uint8)
    name = save_thumbnail(tmp_path / "t", frame, [car()], "green", "abcdef123", max_width=1280)
    assert name.endswith("_abcdef12_green.jpg")
    for _ in range(3):
        save_training_frame(tmp_path / "tr", frame, [Box(2, "car", 0.9, 0, 0, 1920, 720)], "abcdef123")
    label = next((tmp_path / "tr").glob("*.txt")).read_text()
    assert label == "2 0.500000 0.500000 1.000000 1.000000"
    assert prune_training(tmp_path / "tr", 1) == 2
