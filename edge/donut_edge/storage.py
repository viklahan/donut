"""Annotated thumbnails (shown in the dashboard) and YOLO training frames, with rolling cleanup."""
from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np

from .rules import Box

log = logging.getLogger("edge.storage")

_BOX_BGR = {
    "red": (0, 0, 220), "orange": (0, 128, 255), "yellow": (0, 220, 220), "green": (0, 200, 0),
    "teal": (200, 180, 0), "blue": (220, 100, 0), "purple": (180, 0, 180), "white": (240, 240, 240),
    "black": (80, 80, 80), "silver": (180, 180, 180),
}
_LEVEL_BGR = {"green": (0, 200, 0), "yellow": (0, 200, 220), "red": (0, 0, 220)}


def _stamp() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")[:-3]


def save_thumbnail(directory: Path, frame: np.ndarray, boxes: list[Box], level: str,
                   camera_id: str, max_width: int) -> str:
    """Draw boxes, downscale, write JPEG. Returns the file name (the API serves it)."""
    directory.mkdir(parents=True, exist_ok=True)
    img = frame.copy()
    default = _LEVEL_BGR.get(level, (180, 180, 180))
    for b in boxes:
        c = _BOX_BGR.get(b.color, default)
        text = f"{b.label} {b.conf:.2f}"
        cv2.rectangle(img, (b.x1, b.y1), (b.x2, b.y2), c, 2)
        (tw, th), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 0.45, 1)
        cv2.rectangle(img, (b.x1, b.y1 - th - 6), (b.x1 + tw + 4, b.y1), c, -1)
        cv2.putText(img, text, (b.x1 + 2, b.y1 - 4), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 1)
    h, w = img.shape[:2]
    if w > max_width:
        img = cv2.resize(img, (max_width, int(h * max_width / w)), interpolation=cv2.INTER_AREA)
    name = f"{_stamp()}_{camera_id[:8]}_{level}.jpg"
    cv2.imwrite(str(directory / name), img, [cv2.IMWRITE_JPEG_QUALITY, 80])
    return name


def save_training_frame(directory: Path, frame: np.ndarray, boxes: list[Box], camera_id: str) -> None:
    """640px-wide JPEG + YOLO-format label file (COCO class ids from the base model)."""
    directory.mkdir(parents=True, exist_ok=True)
    h, w = frame.shape[:2]
    scale = 640 / w
    small = cv2.resize(frame, (640, int(h * scale)), interpolation=cv2.INTER_AREA)
    sh, sw = small.shape[:2]
    stem = f"{_stamp()}_{camera_id[:8]}"
    cv2.imwrite(str(directory / f"{stem}.jpg"), small, [cv2.IMWRITE_JPEG_QUALITY, 85])
    lines = []
    for b in boxes:
        x1, y1, x2, y2 = (v * scale for v in (b.x1, b.y1, b.x2, b.y2))
        lines.append(f"{b.cls_id} {(x1 + x2) / 2 / sw:.6f} {(y1 + y2) / 2 / sh:.6f} "
                     f"{(x2 - x1) / sw:.6f} {(y2 - y1) / sh:.6f}")
    (directory / f"{stem}.txt").write_text("\n".join(lines))


def prune_by_age(directory: Path, max_age_hours: float, pattern: str = "*.jpg") -> int:
    cutoff, removed = time.time() - max_age_hours * 3600, 0
    for f in directory.glob(pattern):
        try:
            if f.stat().st_mtime < cutoff:
                f.unlink()
                removed += 1
        except OSError:
            pass
    return removed


def prune_training(directory: Path, max_frames: int) -> int:
    """Keep the newest `max_frames` image/label pairs."""
    imgs = sorted(directory.glob("*.jpg"), key=lambda f: f.stat().st_mtime)
    excess = imgs[:max(0, len(imgs) - max_frames)]
    for img in excess:
        img.unlink(missing_ok=True)
        img.with_suffix(".txt").unlink(missing_ok=True)
    return len(excess)
