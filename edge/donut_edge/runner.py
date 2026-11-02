"""Main loop: poll settings, capture due cameras in parallel, infer sequentially on the GPU, post."""
from __future__ import annotations

import logging
import signal
import time
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone

from .api import ApiClient
from .capture import CaptureError, grab_frame
from .config import EdgeConfig
from .detector import Detector
from .rules import evaluate, new_history
from .storage import prune_by_age, prune_training, save_thumbnail, save_training_frame

log = logging.getLogger("edge")

MAX_BACKOFF_SEC = 300
HOUSEKEEPING_SEC = 600
TICK_SEC = 1.0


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
                st.url, st.failures, st.next_due = c["rtsp_url"], 0, 0.0
                log.info("camera url changed: %s", c["name"])
        for cid in set(self.cams) - seen:
            log.info("camera removed: %s", self.cams.pop(cid).name)

    # ── per-camera work ────────────────────────────────────────────────────

    def handle_frame(self, st: CameraState, frame, settings: dict, now: float) -> None:
        t0 = time.monotonic()
        boxes = self.detector.detect(frame, float(settings["conf_thresh"]))
        v = evaluate(boxes, st.history, int(settings["heavy_traffic_min"]), int(settings["traffic_jam_min"]))
        infer_ms = int((time.monotonic() - t0) * 1000)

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
            if st.pending is None and (force or now >= st.next_due):
                st.pending = self.pool.submit(grab_frame, st.url, self.cfg.capture_timeout_sec)

    def housekeeping(self) -> None:
        n1 = prune_by_age(self.cfg.thumb_dir, self.cfg.thumb_ttl_hours)
        n2 = prune_training(self.cfg.training_dir, self.cfg.max_training_frames)
        if n1 or n2:
            log.info("housekeeping: removed %d thumbnails, %d training frames", n1, n2)

    # ── loop ───────────────────────────────────────────────────────────────

    def run(self) -> None:
        signal.signal(signal.SIGTERM, lambda *_: setattr(self, "stop", True))
        log.info("edge started api=%s", self.cfg.api_url)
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
                if not settings.get("paused") or forced:
                    self.schedule(now, forced)
                self.collect(settings, time.monotonic())
            except Exception:  # noqa: BLE001
                log.exception("loop error")
                time.sleep(5)
            time.sleep(TICK_SEC)
        self.pool.shutdown(wait=False, cancel_futures=True)
        log.info("edge stopped")


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s",
                        datefmt="%H:%M:%S")
    cfg = EdgeConfig()
    cfg.validate()
    Runner(cfg, ApiClient(cfg.api_url, cfg.api_key), Detector(cfg.model_path)).run()
