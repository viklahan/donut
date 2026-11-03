"""Main loop: poll settings, capture due cameras in parallel, infer sequentially on the GPU, post.

RTSP cameras are held open on the hardware decoder and analyzed every live_interval_sec; each
result goes to the API's in-memory "now" state, and is stored as a detection at interval_sec
(or at once when the alert level gets worse). HLS/HTTP cameras keep the one-shot grab every
interval_sec, since their sources only change every few seconds anyway.
"""
from __future__ import annotations

import logging
from collections import deque
import signal
import time
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone

from .api import ApiClient
from .capture import CaptureError, LiveSource, grab_frame, hardware_decode, is_live_url
from .config import EdgeConfig
from .detector import Detector
from .rules import HISTORY_LEN, evaluate, new_history
from .storage import prune_by_age, prune_training, save_thumbnail, save_training_frame

log = logging.getLogger("edge")

MAX_BACKOFF_SEC = 300
HOUSEKEEPING_SEC = 600
TICK_SEC = 0.2
SEVERITY = {"green": 0, "yellow": 1, "red": 2}
MAX_BOXES = 300


def should_persist(now: float, last_persist: float, interval: float, level: str, last_level: str,
                   forced: bool = False) -> bool:
    """Store a detection at the analyzer interval, on a manual trigger, or when things get worse."""
    return forced or now - last_persist >= interval or SEVERITY.get(level, 0) > SEVERITY.get(last_level, 0)


def box_payload(boxes, width: int, height: int) -> list[list]:
    """Boxes as [label, conf, x1, y1, x2, y2], coordinates as 0..1 fractions of the frame."""
    return [[b.label, round(b.conf, 3), round(b.x1 / width, 4), round(b.y1 / height, 4),
             round(b.x2 / width, 4), round(b.y2 / height, 4)] for b in boxes[:MAX_BOXES]]


@dataclass
class CameraState:
    id: str
    name: str
    url: str
    next_due: float = 0.0
    failures: int = 0
    last_training_save: float = 0.0
    history: object = field(default_factory=new_history)
    pending: Future | None = None
    live: LiveSource | None = None
    opening: Future | None = None
    next_live: float = 0.0
    last_persist: float = float("-inf")
    last_level: str = "green"
    hw_refused: bool = False  # hardware path failed for this camera: use one-shot grabs instead

    def backoff(self) -> float:
        return min(MAX_BACKOFF_SEC, 10 * 2 ** min(self.failures - 1, 5))


class Runner:
    def __init__(self, cfg: EdgeConfig, api: ApiClient, detector: Detector):
        self.cfg, self.api, self.detector = cfg, api, detector
        self.cams: dict[str, CameraState] = {}
        self.pool = ThreadPoolExecutor(max_workers=cfg.capture_workers, thread_name_prefix="capture")
        self.stop = False
        self.last_trigger: str | None = None
        self.next_camera_refresh = 0.0
        self.next_housekeeping = 0.0
        self.hw = hardware_decode()

    # ── camera list ────────────────────────────────────────────────────────

    def refresh_cameras(self) -> None:
        cams = self.api.cameras()
        if cams is None:
            return  # API down: keep working on the cameras we know
        if self.cfg.camera_ids:
            cams = [c for c in cams if c["id"] in self.cfg.camera_ids]
        seen = set()
        for c in cams:
            seen.add(c["id"])
            st = self.cams.get(c["id"])
            if st is None:
                self.cams[c["id"]] = CameraState(c["id"], c["name"], c["rtsp_url"])
                log.info("camera added: %s", c["name"])
            elif st.url != c["rtsp_url"]:
                self._close_live(st)
                st.url, st.failures, st.next_due, st.hw_refused = c["rtsp_url"], 0, 0.0, False
                log.info("camera url changed: %s", c["name"])
        for cid in set(self.cams) - seen:
            st = self.cams.pop(cid)
            self._close_live(st)
            log.info("camera removed: %s", st.name)

    def uses_live(self, st: CameraState) -> bool:
        return self.hw and is_live_url(st.url) and not st.hw_refused

    @staticmethod
    def _close_live(st: CameraState) -> None:
        if st.live is not None:
            st.live.close()
            st.live = None

    # ── per-camera work ────────────────────────────────────────────────────

    def handle_frame(self, st: CameraState, frame, settings: dict, now: float,
                     live: bool = False, forced: bool = False) -> None:
        t0 = time.monotonic()
        boxes = self.detector.detect(frame, float(settings["conf_thresh"]))
        heavy, jam = int(settings["heavy_traffic_min"]), int(settings["traffic_jam_min"])
        # live frames between stored detections must not shift the stored rolling average
        v = evaluate(boxes, deque(st.history, maxlen=HISTORY_LEN), heavy, jam)
        persist = not live or should_persist(now, st.last_persist, int(settings["interval_sec"]),
                                             v.level, st.last_level, forced)
        if persist:
            v = evaluate(boxes, st.history, heavy, jam)
        infer_ms = int((time.monotonic() - t0) * 1000)
        h, w = frame.shape[:2]
        self.api.put_now(st.id, {
            "analyzed_at": datetime.now(timezone.utc).isoformat(), "alert_level": v.level,
            "vehicle_count": v.vehicle_count, "reasoning": v.reasoning[:1000], "objects": v.objects[:200],
            "processing_time_ms": infer_ms, "frame_width": w, "frame_height": h,
            "boxes": box_payload(boxes, w, h), "live": live,
        })
        if not persist:
            return
        st.last_persist, st.last_level = now, v.level

        if now - st.last_training_save >= self.cfg.training_interval_sec:
            save_training_frame(self.cfg.training_dir, frame, boxes, st.id)
            st.last_training_save = now

        thumb = save_thumbnail(self.cfg.thumb_dir, frame, boxes, v.level, st.id, self.cfg.thumb_max_width)
        ok = self.api.post_detection({
            "camera_id": st.id, "alert_level": v.level, "objects": v.objects, "anomalies": v.anomalies,
            "reasoning": v.reasoning, "vehicle_count": v.vehicle_count, "model_used": self.detector.name,
            "processing_time_ms": infer_ms, "frame_url": thumb,
        })
        log.info("%-24s %-6s %s%s", st.name[:24], v.level.upper(), v.reasoning[:90], "" if ok else "  (post failed)")

    def collect(self, settings: dict, now: float) -> None:
        for st in list(self.cams.values()):
            fut = st.pending
            if fut is None or not fut.done():
                continue
            st.pending = None
            interval = int(settings["interval_sec"])
            try:
                frame = fut.result()
            except CaptureError as e:
                self._failed(st, str(e), now)
                continue
            except Exception as e:  # noqa: BLE001 - never let one camera kill the loop
                self._failed(st, f"capture error: {e}", now)
                continue
            try:
                self.handle_frame(st, frame, settings, now)
                if st.failures:
                    log.info("%s recovered after %d failures", st.name, st.failures)
                st.failures = 0
                st.next_due = now + interval
            except Exception:  # noqa: BLE001
                log.exception("processing failed for %s", st.name)
                st.next_due = now + interval

    def _failed(self, st: CameraState, reason: str, now: float) -> None:
        st.failures += 1
        st.next_due = now + st.backoff()
        log.warning("%s: %s (attempt %d, retry in %.0fs)", st.name, reason, st.failures, st.backoff())
        self.api.report_status(st.id, ok=False, error=reason)

    def schedule(self, now: float, force: bool) -> None:
        for st in self.cams.values():
            if self.uses_live(st):
                if st.live is None and st.opening is None and (force or now >= st.next_due):
                    st.opening = self.pool.submit(LiveSource, st.url, self.cfg.capture_timeout_sec,
                                                  self.cfg.live_max_side)
                continue
            if st.pending is None and (force or now >= st.next_due):
                st.pending = self.pool.submit(grab_frame, st.url, self.cfg.capture_timeout_sec)

    def live_tick(self, settings: dict, now: float, forced: bool, paused: bool) -> None:
        """Pick up live sources that finished opening; analyze each open one every live_interval_sec."""
        for st in list(self.cams.values()):
            if st.opening is not None and st.opening.done():
                fut, st.opening = st.opening, None
                try:
                    st.live = fut.result()
                    log.info("%s: live on hardware decoder, %dx%d -> %dx%d every %.1fs", st.name,
                             *st.live.source_size, st.live.width, st.live.height, self.cfg.live_interval_sec)
                except CaptureError as e:
                    if "hardware decode unavailable" in str(e):
                        st.hw_refused = True
                    self._failed(st, str(e), now)
                except Exception as e:  # noqa: BLE001
                    st.hw_refused = True  # unknown hardware-path failure: fall back to one-shot grabs
                    self._failed(st, f"live open error: {e}", now)
            if st.live is None or (paused and not forced) or (now < st.next_live and not forced):
                continue
            st.next_live = now + self.cfg.live_interval_sec
            try:
                frame = st.live.read(2.0)
            except CaptureError as e:
                self._close_live(st)
                self._failed(st, str(e), now)
                continue
            try:
                self.handle_frame(st, frame, settings, now, live=True, forced=forced)
                if st.failures:
                    log.info("%s recovered after %d failures", st.name, st.failures)
                st.failures = 0
            except Exception:  # noqa: BLE001
                log.exception("processing failed for %s", st.name)

    def housekeeping(self) -> None:
        n1 = prune_by_age(self.cfg.thumb_dir, self.cfg.thumb_ttl_hours)
        n2 = prune_training(self.cfg.training_dir, self.cfg.max_training_frames)
        if n1 or n2:
            log.info("housekeeping: removed %d thumbnails, %d training frames", n1, n2)

    # ── loop ───────────────────────────────────────────────────────────────

    def run(self) -> None:
        signal.signal(signal.SIGTERM, lambda *_: setattr(self, "stop", True))
        log.info("edge started api=%s hardware_decode=%s live_interval=%.1fs", self.cfg.api_url, self.hw,
                 self.cfg.live_interval_sec)
        last_settings_poll, settings = 0.0, self.api.settings()
        self.last_trigger = settings.get("trigger_at")  # don't fire a stale trigger on startup
        while not self.stop:
            now = time.monotonic()
            try:
                if now >= self.next_camera_refresh:
                    self.refresh_cameras()
                    self.next_camera_refresh = now + self.cfg.camera_refresh_sec
                if now - last_settings_poll >= 5:
                    settings, last_settings_poll = self.api.settings(), now
                if now >= self.next_housekeeping:
                    self.housekeeping()
                    self.next_housekeeping = now + HOUSEKEEPING_SEC

                trig = settings.get("trigger_at")
                forced = bool(trig) and trig != self.last_trigger
                if forced:
                    self.last_trigger = trig
                    log.info("manual trigger received")
                paused = bool(settings.get("paused"))
                if not paused or forced:
                    self.schedule(now, forced)
                self.collect(settings, time.monotonic())
                self.live_tick(settings, time.monotonic(), forced, paused)
            except Exception:  # noqa: BLE001
                log.exception("loop error")
                time.sleep(5)
            time.sleep(TICK_SEC)
        for st in self.cams.values():
            self._close_live(st)
        self.pool.shutdown(wait=False, cancel_futures=True)
        log.info("edge stopped")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s",
                        datefmt="%H:%M:%S")
    cfg = EdgeConfig()
    cfg.validate()
    Runner(cfg, ApiClient(cfg.api_url, cfg.api_key), Detector(cfg.model_path)).run()
