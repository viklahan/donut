"""Single-frame capture from RTSP/HLS/HTTP sources."""
from __future__ import annotations

import cv2
import numpy as np


class CaptureError(RuntimeError):
    pass


def grab_frame(url: str, timeout_sec: int = 20) -> np.ndarray:
    """Open the stream, read one frame, close. Raises CaptureError with a short reason."""
    if not url.lower().startswith(("rtsp://", "rtsps://", "http://", "https://")) or " " in url.strip():
        raise CaptureError("unsupported stream URL")
    ms = timeout_sec * 1000
    cap = cv2.VideoCapture(url, cv2.CAP_FFMPEG,
                           [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, ms, cv2.CAP_PROP_READ_TIMEOUT_MSEC, ms])
    try:
        if not cap.isOpened():
            raise CaptureError("could not open stream")
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        ok, frame = cap.read()
        if not ok or frame is None or frame.size == 0:
            raise CaptureError("stream opened but returned no frame")
        return frame
    finally:
        cap.release()
