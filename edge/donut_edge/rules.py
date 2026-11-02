"""Turn per-frame detections into an alert level, anomalies and a readable summary.

Pure functions, no I/O, so they're easy to test and to tune.
"""
from __future__ import annotations

from collections import Counter, deque
from dataclasses import dataclass

VEHICLE_CLASSES = frozenset({"car", "truck", "bus", "motorcycle", "bicycle"})
HAZARD_CLASSES = frozenset({"person"})
HISTORY_LEN = 3


@dataclass(frozen=True)
class Box:
    cls_id: int
    cls_name: str
    conf: float
    x1: int
    y1: int
    x2: int
    y2: int
    color: str = ""

    @property
    def label(self) -> str:
        return f"{self.color} {self.cls_name}" if self.color else self.cls_name


@dataclass(frozen=True)
class Verdict:
    level: str
    anomalies: list[str]
    vehicle_count: int
    reasoning: str
    objects: list[str]


def evaluate(boxes: list[Box], history: deque, heavy_min: int, jam_min: int) -> Verdict:
    """`history` is the camera's recent vehicle counts; it is appended to."""
    classes = Counter(b.cls_name for b in boxes)
    labels = Counter(b.label for b in boxes)
    vehicles = sum(classes[c] for c in VEHICLE_CLASSES)
    history.append(vehicles)
    avg = sum(history) / len(history)

    level, anomalies = "green", []
    people = sum(classes[c] for c in HAZARD_CLASSES)
    if people:
        anomalies.append(f"{people} pedestrian{'s' if people > 1 else ''} detected in roadway")
        level = "red"

    if vehicles >= jam_min:
        anomalies.append(f"traffic jam: {vehicles} vehicles")
        level = "red"
    elif vehicles >= heavy_min:
        anomalies.append(f"heavy traffic: {vehicles} vehicles")
        level = "yellow" if level == "green" else level
    elif len(history) == history.maxlen and avg >= heavy_min:
        anomalies.append(f"sustained congestion: avg {avg:.0f} vehicles")
        level = "yellow" if level == "green" else level

    breakdown = ", ".join(f"{n}× {lbl}" for lbl, n in labels.most_common()) or "no detections"
    return Verdict(level=level, anomalies=anomalies, vehicle_count=vehicles,
                   reasoning=f"{vehicles} vehicles ({len(history)}-cycle avg {avg:.0f}) | {breakdown}",
                   objects=sorted(labels))


def new_history() -> deque:
    return deque(maxlen=HISTORY_LEN)
