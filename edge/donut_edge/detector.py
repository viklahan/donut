"""YOLO wrapper (TensorRT engine when available, PyTorch weights otherwise)."""
from __future__ import annotations

import logging
from pathlib import Path

import numpy as np

from .colors import get_vehicle_color
from .rules import VEHICLE_CLASSES, Box

log = logging.getLogger("edge.detector")


class Detector:
    def __init__(self, model_path: str, device: int = 0):
        from ultralytics import YOLO  # heavy import, keep it out of module import time

        self.is_trt = model_path.endswith(".engine")
        self.model = YOLO(model_path, task="detect")
        self.kw = {} if self.is_trt else {"device": device}
        self.name = Path(model_path).stem
        log.info("model %s (tensorrt=%s)", Path(model_path).name, self.is_trt)

    def detect(self, frame: np.ndarray, conf: float) -> list[Box]:
        boxes = []
        for r in self.model(frame, verbose=False, conf=conf, **self.kw):
            for b in r.boxes:
                cls_id = int(b.cls)
                name = self.model.names[cls_id]
                x1, y1, x2, y2 = map(int, b.xyxy[0])
                color = ""
                if name in VEHICLE_CLASSES:
                    color = get_vehicle_color(frame[max(0, y1):y2, max(0, x1):x2])
                boxes.append(Box(cls_id, name, float(b.conf), x1, y1, x2, y2, color))
        return boxes
