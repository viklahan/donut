"""Frame sources: one-shot grabs for HLS/HTTP, a hardware-decoded live feed for RTSP."""
from __future__ import annotations

import logging

import cv2
import numpy as np

log = logging.getLogger("edge.capture")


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


# ── live RTSP on the Jetson's hardware decoder ──────────────────────────────

_gst = None


def _gst_ready():
    """GStreamer with NVIDIA's decoder, or None. Checked once."""
    global _gst
    if _gst is None:
        try:
            import gi
            gi.require_version("Gst", "1.0")
            from gi.repository import Gst
            Gst.init(None)
            ok = all(Gst.ElementFactory.find(e) for e in ("rtspsrc", "decodebin", "nvv4l2decoder", "nvvidconv"))
            _gst = Gst if ok else False
            log.info("hardware decode %s", "available" if ok else "unavailable (missing GStreamer elements)")
        except (ImportError, ValueError) as e:
            log.info("hardware decode unavailable: %s", e)
            _gst = False
    return _gst or None


def is_live_url(url: str) -> bool:
    return url.lower().startswith(("rtsp://", "rtsps://"))


def analysis_size(w: int, h: int, max_side: int) -> tuple[int, int]:
    """Scale (w, h) so the long side is at most max_side; even numbers for the scaler."""
    k = min(1.0, max_side / max(w, h))
    return max(2, round(w * k) // 2 * 2), max(2, round(h * k) // 2 * 2)


# Video pad only (cameras also send audio); decodebin picks nvv4l2decoder for H.264/H.265.
_HEAD = ("rtspsrc name=src protocols=tcp latency=0 ! application/x-rtp,media=video "
         "! decodebin ! ")


class LiveSource:
    """Keeps an RTSP stream open; NVDEC decodes, the VIC scales, read() returns the newest frame.

    The URL is set as a property, never put in a pipeline string or a process argument, so
    camera credentials don't appear in logs or `ps`. appsink holds one buffer and drops the
    rest, so a read is never behind the camera by more than one frame.
    """

    def __init__(self, url: str, timeout_sec: int = 20, max_side: int = 1280):
        Gst = _gst_ready()
        if Gst is None:
            raise CaptureError("hardware decode unavailable")
        self.Gst, self.url, self.timeout = Gst, url, timeout_sec
        # 1) decoded size: read it off the first frame without copying it out of GPU memory
        w, h = self._probe_size()
        self.width, self.height = analysis_size(w, h, max_side)
        self.source_size = (w, h)
        # 2) the real pipeline at a fixed analysis size (renegotiating mid-stream breaks NVMM copies)
        self.pipe = Gst.parse_launch(
            _HEAD + f"nvvidconv ! video/x-raw,format=BGRx,width={self.width},height={self.height} "
            "! appsink name=sink max-buffers=1 drop=true sync=false")
        self.pipe.get_by_name("src").set_property("location", url)
        self.sink = self.pipe.get_by_name("sink")
        self.pipe.set_state(Gst.State.PLAYING)
        self.read(timeout_sec)  # fail fast if it never produces a frame

    def _probe_size(self) -> tuple[int, int]:
        Gst = self.Gst
        p = Gst.parse_launch(_HEAD + "appsink name=sink max-buffers=1 drop=true sync=false")
        p.get_by_name("src").set_property("location", self.url)
        try:
            p.set_state(Gst.State.PLAYING)
            s = p.get_by_name("sink").emit("try-pull-sample", self.timeout * Gst.SECOND)
            if s is None:
                raise CaptureError(self._bus_error(p) or "no video from the camera")
            st = s.get_caps().get_structure(0)
            return st.get_value("width"), st.get_value("height")
        finally:
            p.set_state(Gst.State.NULL)

    def _bus_error(self, pipe) -> str | None:
        msg = pipe.get_bus().pop_filtered(self.Gst.MessageType.ERROR)
        if msg is None:
            return None
        err, _ = msg.parse_error()
        return f"stream error: {err.message}"[:200]

    def read(self, timeout_sec: float = 2.0) -> np.ndarray:
        s = self.sink.emit("try-pull-sample", int(timeout_sec * self.Gst.SECOND))
        if s is None:
            raise CaptureError(self._bus_error(self.pipe) or "live stream stalled")
        buf = s.get_buffer()
        ok, info = buf.map(self.Gst.MapFlags.READ)
        if not ok:
            raise CaptureError("could not map frame")
        try:
            stride = len(info.data) // self.height
            rows = np.frombuffer(info.data, np.uint8, self.height * stride).reshape(self.height, stride)
            return rows[:, : self.width * 4].reshape(self.height, self.width, 4)[:, :, :3].copy()
        finally:
            buf.unmap(info)

    def close(self) -> None:
        self.pipe.set_state(self.Gst.State.NULL)


def hardware_decode() -> bool:
    """True when RTSP cameras can be held open on NVDEC (GStreamer + NVIDIA plugins present)."""
    return _gst_ready() is not None
