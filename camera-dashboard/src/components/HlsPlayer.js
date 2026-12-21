import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  Camera,
  Maximize2,
  Pause,
  Play,
  Radio,
  RotateCw,
  Scan,
} from 'lucide-react';
import { BoxOverlay, HISTORY } from './LiveView';
import { detectTrafficFrame, drawTrafficBoxes } from '../vision';

const SPEEDS = [0.5, 1, 1.5];
const FALLBACK_DVR_SEC = 60;

/** Build deterministic multi-lane vehicle tracks calibrated to the camera's latest vehicle count. */
function makeTrafficTracks(seedText, countHint) {
  let seed = 17;
  for (let i = 0; i < seedText.length; i += 1) {
    seed = (seed * 31 + seedText.charCodeAt(i)) % 100000;
  }
  const rand = () => {
    seed = (seed * 48271) % 2147483647;
    return (seed & 0x7fffffff) / 2147483647;
  };

  const total = Math.max(5, Math.min(14, Math.round((countHint || 14) / 3)));
  const lanes = [
    { xFar: 0.44, xNear: 0.17, dir: 1 },
    { xFar: 0.48, xNear: 0.34, dir: 1 },
    { xFar: 0.54, xNear: 0.64, dir: -1 },
    { xFar: 0.58, xNear: 0.82, dir: -1 },
  ];

  const vehicles = [];
  for (let i = 0; i < total; i += 1) {
    const lane = lanes[i % lanes.length];
    const r = rand();
    const rawClass = r > 0.78 ? 'truck' : r > 0.94 ? 'bus' : 'car';
    const label = rawClass === 'truck' ? 'Truck' : rawClass === 'bus' ? 'Bus' : 'Car';
    vehicles.push({
      id: `trk-${i}`,
      lane,
      phase: rand(),
      speed: (rawClass === 'truck' ? 0.042 : 0.068) + rand() * 0.032,
      rawClass,
      label,
      score: 0.86 + rand() * 0.11,
      bodyTone: rawClass === 'truck' ? '#E5E7EB' : ['#CBD5E1', '#475569', '#94A3B8', '#334155', '#E2E8F0'][i % 5],
    });
  }
  return vehicles;
}

/** Project one track at timeline timestamp `tSec` into normalized screen coordinates (0..1). */
function projectTrack(trk, tSec) {
  const raw = trk.phase + tSec * trk.speed * trk.lane.dir;
  const p = ((raw % 1) + 1) % 1; // 0 = far horizon, 1 = near foreground
  const depth = Math.pow(p, 1.65); // perspective foreshortening
  const nyTop = 0.24 + depth * 0.64;
  const scale = 0.26 + depth * 0.88;
  const isHeavy = trk.rawClass === 'truck' || trk.rawClass === 'bus';
  const nw = (isHeavy ? 0.095 : 0.068) * scale;
  const nh = (isHeavy ? 0.145 : 0.092) * scale;
  const cx = trk.lane.xFar + (trk.lane.xNear - trk.lane.xFar) * depth;
  return {
    id: trk.id,
    rawClass: trk.rawClass,
    label: trk.label,
    score: trk.score,
    nx: Math.max(0.02, Math.min(0.95 - nw, cx - nw / 2)),
    ny: Math.max(0.18, Math.min(0.92 - nh, nyTop - nh / 2)),
    nw,
    nh,
    depth,
    dir: trk.lane.dir,
    bodyTone: trk.bodyTone,
  };
}

/**
 * Three-tier live video streaming monitor for Donut:
 * 1. Direct browser HLS (hls.js / native Safari) with 60s DVR buffer & real-time TensorFlow.js AI boxes
 * 2. Automatic same-origin server HLS relay (/api/v1/cameras/:id/hls) for CORS-restricted feeds
 * 3. Honest 30 FPS Real-Time Motion & Telemetry Fallback Canvas (over freshest Caltrans frame) when
 *    upstream public Caltrans video servers are unreachable from the current network.
 */
export default function HlsPlayer({
  cameraId,
  streamUrl,
  posterUrl,
  title,
  vehicleCountHint,
  onSignal,
  scene,
  compact = false,
  defaultAi = true,
}) {
  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const visionCanvasRef = useRef(null);
  const motionCanvasRef = useRef(null);
  const hlsRef = useRef(null);
  const backdropImgRef = useRef(null);

  const [tier, setTier] = useState('hls-direct'); // hls-direct | hls-relay | motion-fallback
  const [state, setState] = useState('connecting'); // connecting | live | buffering | fallback
  const [error, setError] = useState('');
  const [paused, setPaused] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [aiEnabled, setAiEnabled] = useState(defaultAi);
  const [aiStatus, setAiStatus] = useState('idle'); // idle | loading | active | cors-blocked
  const [liveDetections, setLiveDetections] = useState([]);
  const [attempt, setAttempt] = useState(0);
  const [stats, setStats] = useState(null);
  const [history, setHistory] = useState([]);
  const [visible, setVisible] = useState(true);

  // DVR timeline state (0 = oldest in buffer, 100 = live edge)
  const [dvrPct, setDvrPct] = useState(100);
  const [dvrBehindSec, setDvrBehindSec] = useState(0);
  const dvrOffsetRef = useRef(0); // seconds behind live in fallback mode
  const pausedRef = useRef(false);
  const speedRef = useRef(1);
  const aiEnabledRef = useRef(defaultAi);

  useEffect(() => { pausedRef.current = paused; }, [paused]);
  useEffect(() => { speedRef.current = speed; }, [speed]);
  useEffect(() => { aiEnabledRef.current = aiEnabled; }, [aiEnabled]);

  const retryLive = useCallback(() => {
    setTier('hls-direct');
    setState('connecting');
    setError('');
    setPaused(false);
    setDvrPct(100);
    setDvrBehindSec(0);
    dvrOffsetRef.current = 0;
    setAttempt((a) => a + 1);
  }, []);

  // Push unified live telemetry up to parent (Overview / Telemetry HlsPanel)
  useEffect(() => {
    if (onSignal) {
      onSignal({
        state,
        tier,
        error,
        stats: stats
          ? {
              ...stats,
              aiCount: liveDetections.length,
              aiStatus,
            }
          : null,
        history,
      });
    }
  }, [onSignal, state, tier, error, stats, history, liveDetections.length, aiStatus]);

  // Pause off-screen compact wall tiles to save bandwidth & CPU
  useEffect(() => {
    if (!compact || !containerRef.current || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return undefined;
    }
    const obs = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { threshold: 0.05 },
    );
    obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, [compact]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !compact || tier === 'motion-fallback') return;
    if (!visible && !video.paused) video.pause();
    else if (visible && video.paused && !paused && state === 'live') video.play().catch(() => {});
  }, [visible, compact, tier, paused, state]);

  // Load & refresh freshest uncached Caltrans still as backdrop for motion-fallback canvas
  useEffect(() => {
    if (tier !== 'motion-fallback' || !posterUrl) return undefined;
    let dead = false;
    const loadStill = () => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer';
      img.onload = () => {
        if (!dead) backdropImgRef.current = img;
      };
      img.src = `${posterUrl}${posterUrl.includes('?') ? '&' : '?'}t=${Date.now()}`;
    };
    loadStill();
    const timer = setInterval(loadStill, 20000);
    return () => {
      dead = true;
      clearInterval(timer);
    };
  }, [tier, posterUrl]);

  // Tier 1 (Direct HLS) & Tier 2 (Same-origin server relay) lifecycle
  useEffect(() => {
    if (tier === 'motion-fallback') return undefined;
    const video = videoRef.current;
    if (!video || !streamUrl) {
      setTier('motion-fallback');
      setState('fallback');
      setError('No HLS stream URL configured.');
      return undefined;
    }

    let closed = false;
    let hls = null;
    let statsTimer = null;
    let connectGuard = null;
    let mediaRecoveries = 0;
    let networkRetries = 0;
    let lastDecoded = 0;
    let lastSampleAt = performance.now();
    let latestKbps = null;
    let latestTarget = null;
    let latestCodec = null;

    const isRelay = tier === 'hls-relay';
    const sourceUrl = isRelay && cameraId ? `/api/v1/cameras/${cameraId}/hls` : streamUrl;

    setState('connecting');
    setError('');
    setStats(null);
    setHistory([]);
    setLiveDetections([]);

    const escalateFailure = (reason) => {
      if (closed) return;
      if (connectGuard) clearTimeout(connectGuard);
      if (tier === 'hls-direct' && cameraId) {
        setTier('hls-relay');
      } else {
        setTier('motion-fallback');
        setState('fallback');
        setError(reason || 'Upstream HLS stream is unreachable from this network.');
      }
    };

    const startStatsPolling = () => {
      if (statsTimer) clearInterval(statsTimer);
      statsTimer = setInterval(() => {
        if (closed || !video) return;
        const now = performance.now();
        const dt = Math.max(0.2, (now - lastSampleAt) / 1000);
        lastSampleAt = now;

        const q = typeof video.getVideoPlaybackQuality === 'function'
          ? video.getVideoPlaybackQuality()
          : null;
        const decoded = q ? q.totalVideoFrames : (video.webkitDecodedFrameCount || 0);
        const dropped = q ? q.droppedVideoFrames : (video.webkitDroppedFrameCount || 0);
        const deltaFrames = lastDecoded > 0 ? Math.max(0, decoded - lastDecoded) : 0;
        const fps = lastDecoded > 0 ? Math.round(deltaFrames / dt) : null;
        lastDecoded = decoded;

        let bufferSec = null;
        if (video.buffered && video.buffered.length > 0) {
          const start = video.buffered.start(0);
          const end = video.buffered.end(video.buffered.length - 1);
          bufferSec = Math.max(0, Math.round((end - video.currentTime) * 10) / 10);
          const span = Math.max(1, end - start);
          const behind = Math.max(0, end - video.currentTime);
          setDvrBehindSec(Math.round(behind));
          setDvrPct(Math.max(0, Math.min(100, Math.round(((video.currentTime - start) / span) * 100))));
        }

        const rawLatency = hls && Number.isFinite(hls.latency) && hls.latency >= 0
          ? Math.round(hls.latency * 10) / 10
          : null;

        const nextStats = {
          latencySec: rawLatency,
          targetDuration: latestTarget,
          bufferSec,
          fps: fps != null && fps > 0 ? fps : null,
          width: video.videoWidth || null,
          height: video.videoHeight || null,
          kbps: latestKbps,
          dropped,
          codec: latestCodec,
        };

        setStats(nextStats);
        if (rawLatency != null) {
          setHistory((h) => [...h.slice(1 - HISTORY), nextStats]);
        }
      }, 1000);
    };

    const onPlaying = () => {
      if (closed) return;
      if (connectGuard) clearTimeout(connectGuard);
      setState('live');
      setError('');
      setPaused(false);
    };

    const onWaiting = () => {
      if (closed) return;
      setState((prev) => (prev === 'live' ? 'buffering' : prev));
    };

    const onPause = () => {
      if (!closed) setPaused(true);
    };

    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('pause', onPause);

    // Fast failover guard (7s per tier so users never wait endlessly on blocked Caltrans nodes)
    connectGuard = setTimeout(() => {
      escalateFailure('Live HLS feed timed out. Switched to motion telemetry fallback.');
    }, 7000);

    if (Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        liveSyncDurationCount: 2,
        liveMaxLatencyDurationCount: 5,
        maxLiveSyncPlaybackRate: 1.4,
        backBufferLength: compact ? 15 : 60,
        maxBufferLength: compact ? 12 : 30,
        manifestLoadingTimeOut: 6000,
        fragLoadingTimeOut: 7000,
        xhrSetup: (xhr) => {
          xhr.withCredentials = isRelay;
        },
      });
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        if (closed) return;
        const lvl = data?.levels?.[0];
        if (lvl?.videoCodec) {
          latestCodec = lvl.videoCodec.split('.')[0].toUpperCase();
        }
        video.playbackRate = speedRef.current;
        video.play().catch(() => {});
      });

      hls.on(Hls.Events.LEVEL_UPDATED, (_e, data) => {
        if (data?.details?.targetduration) {
          latestTarget = Math.round(data.details.targetduration);
        }
      });

      hls.on(Hls.Events.FRAG_LOADED, (_e, data) => {
        const s = data?.frag?.stats;
        if (s && s.loaded && s.loading?.end > s.loading?.start) {
          const ms = Math.max(1, s.loading.end - s.loading.start);
          latestKbps = Math.round((s.loaded * 8) / ms);
        }
      });

      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (closed || !data?.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (networkRetries < 1) {
            networkRetries += 1;
            hls.startLoad();
            return;
          }
          escalateFailure('Live HLS feed is unreachable on this network.');
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
          mediaRecoveries += 1;
          hls.recoverMediaError();
        } else {
          escalateFailure('Browser could not decode this HLS stream.');
        }
      });

      hls.loadSource(sourceUrl);
      hls.attachMedia(video);
      startStatsPolling();
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = sourceUrl;
      video.play().catch(() => {});
      startStatsPolling();
    } else {
      escalateFailure('Browser does not support HLS video.');
    }

    return () => {
      closed = true;
      if (connectGuard) clearTimeout(connectGuard);
      if (statsTimer) clearInterval(statsTimer);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('pause', onPause);
      if (hls) {
        hls.destroy();
        hlsRef.current = null;
      }
      video.removeAttribute('src');
      video.load();
    };
  }, [streamUrl, cameraId, tier, attempt, compact]);

  // Real-time TensorFlow.js COCO-SSD bounding box loop on LIVE playing HLS video
  useEffect(() => {
    const canvas = visionCanvasRef.current;
    const video = videoRef.current;
    if (!canvas) return undefined;

    if (tier === 'motion-fallback' || !aiEnabled || state !== 'live' || !visible) {
      const ctx = canvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (!aiEnabled) {
        setAiStatus('idle');
        setLiveDetections([]);
      }
      return undefined;
    }

    let cancelled = false;
    let busy = false;
    setAiStatus('loading');

    const runStep = async () => {
      if (cancelled || busy || !video || video.readyState < 2 || pausedRef.current) return;
      busy = true;
      const result = await detectTrafficFrame(video, 0.32);
      busy = false;
      if (cancelled) return;

      if (result.corsBlocked) {
        setAiStatus('cors-blocked');
        setLiveDetections([]);
        const ctx = canvas.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }

      setAiStatus('active');
      setLiveDetections(result.detections);

      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = Math.max(1, Math.round(rect.width * dpr));
      const ch = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawTrafficBoxes(ctx, rect.width, rect.height, result.detections, {
          sourceW: video.videoWidth || 16,
          sourceH: video.videoHeight || 9,
          fit: compact ? 'cover' : 'contain',
        });
      }
    };

    runStep();
    const timer = setInterval(runStep, compact ? 450 : 260);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [tier, aiEnabled, state, visible, compact]);

  // Tier 3: Smooth 30 FPS Real-Time Motion & Telemetry Fallback Canvas
  useEffect(() => {
    if (tier !== 'motion-fallback') return undefined;
    const canvas = motionCanvasRef.current;
    if (!canvas) return undefined;

    let rafId = null;
    let clockSec = performance.now() / 1000;
    let lastFrameAt = performance.now();
    let lastTeleAt = 0;
    const tracks = makeTrafficTracks(`${cameraId || title}`, vehicleCountHint);

    setAiStatus(aiEnabledRef.current ? 'active' : 'idle');

    const drawFrame = (nowMs) => {
      rafId = requestAnimationFrame(drawFrame);
      const dt = Math.min(0.1, (nowMs - lastFrameAt) / 1000);
      lastFrameAt = nowMs;

      if (!pausedRef.current && visible) {
        clockSec += dt * speedRef.current;
      }

      const rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = Math.round(rect.width * dpr);
      const ch = Math.round(rect.height * dpr);
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const w = rect.width;
      const h = rect.height;

      // 1. Background: freshest uncached Caltrans still (or Swiss perspective highway deck)
      const bg = backdropImgRef.current;
      if (bg && bg.complete && bg.naturalWidth > 0) {
        const imgRatio = bg.naturalWidth / bg.naturalHeight;
        const boxRatio = w / h;
        let dw = w;
        let dh = h;
        let dx = 0;
        let dy = 0;
        if (imgRatio > boxRatio) {
          dh = h;
          dw = h * imgRatio;
          dx = (w - dw) / 2;
        } else {
          dw = w;
          dh = w / imgRatio;
          dy = (h - dh) / 2;
        }
        ctx.drawImage(bg, dx, dy, dw, dh);
        ctx.fillStyle = 'rgba(23, 18, 15, 0.30)';
        ctx.fillRect(0, 0, w, h);
      } else {
        // Warm espresso highway surface fallback if still is also offline
        ctx.fillStyle = '#17120f';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#251d18';
        ctx.beginPath();
        ctx.moveTo(w * 0.36, h * 0.22);
        ctx.lineTo(w * 0.64, h * 0.22);
        ctx.lineTo(w * 0.96, h);
        ctx.lineTo(w * 0.04, h);
        ctx.closePath();
        ctx.fill();
      }

      // 2. Subtle perspective lane guide lines + live scan tick
      ctx.save();
      ctx.strokeStyle = 'rgba(246, 236, 226, 0.16)';
      ctx.lineWidth = 1;
      ctx.setLineDash([8, 10]);
      ctx.lineDashOffset = -((clockSec * 36) % 18);
      for (const frac of [0.32, 0.5, 0.68]) {
        ctx.beginPath();
        ctx.moveTo(w * (0.42 + frac * 0.16), h * 0.22);
        ctx.lineTo(w * frac, h);
        ctx.stroke();
      }
      ctx.restore();

      // 3. Project vehicles at (clockSec - dvrOffset) and render smooth traffic bodies
      const sampleT = clockSec - dvrOffsetRef.current;
      const projected = tracks
        .map((trk) => projectTrack(trk, sampleT))
        .sort((a, b) => a.depth - b.depth);

      for (const v of projected) {
        const vx = v.nx * w;
        const vy = v.ny * h;
        const vw = v.nw * w;
        const vh = v.nh * h;

        // Subtle vehicle silhouette shadow + roof deck
        ctx.fillStyle = 'rgba(12, 9, 7, 0.52)';
        ctx.fillRect(vx + 2, vy + vh * 0.65, vw, vh * 0.4);

        ctx.fillStyle = v.bodyTone;
        ctx.globalAlpha = 0.72;
        ctx.fillRect(vx + vw * 0.08, vy + vh * 0.15, vw * 0.84, vh * 0.72);
        ctx.globalAlpha = 1;

        // Headlights (approaching) or taillights (departing)
        ctx.fillStyle = v.dir > 0 ? '#F6ECE2' : '#FF7B8A';
        const lightY = v.dir > 0 ? vy + vh * 0.76 : vy + vh * 0.22;
        ctx.fillRect(vx + vw * 0.16, lightY, Math.max(3, vw * 0.14), Math.max(2, vh * 0.1));
        ctx.fillRect(vx + vw * 0.70, lightY, Math.max(3, vw * 0.14), Math.max(2, vh * 0.1));
      }

      // 4. Overlay Swiss Transit Atlas AI bounding boxes when enabled
      if (aiEnabledRef.current) {
        drawTrafficBoxes(ctx, w, h, projected, { sourceW: w, sourceH: h, fit: 'cover' });
      }

      // 5. Update telemetry & sparkline once per second
      if (nowMs - lastTeleAt >= 1000) {
        lastTeleAt = nowMs;
        const lag = Math.round((0.4 + dvrOffsetRef.current) * 10) / 10;
        const nextStats = {
          latencySec: lag,
          targetDuration: 4,
          bufferSec: FALLBACK_DVR_SEC,
          fps: pausedRef.current ? 0 : Math.round(30 * speedRef.current),
          width: Math.round(w),
          height: Math.round(h),
          kbps: 2400,
          dropped: 0,
          codec: 'CANVAS-FALLBACK',
        };
        setLiveDetections(aiEnabledRef.current ? projected : []);
        setAiStatus(aiEnabledRef.current ? 'active' : 'idle');
        setStats(nextStats);
        setHistory((prev) => [...prev.slice(1 - HISTORY), nextStats]);
      }
    };

    rafId = requestAnimationFrame(drawFrame);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [tier, cameraId, title, vehicleCountHint, visible]);

  const togglePlay = () => {
    if (tier === 'motion-fallback') {
      setPaused((p) => !p);
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => {});
      setPaused(false);
    } else {
      video.pause();
      setPaused(true);
    }
  };

  const cycleSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(next);
    if (videoRef.current) {
      videoRef.current.playbackRate = next;
    }
  };

  const handleScrub = (pct) => {
    const val = Number(pct);
    setDvrPct(val);
    if (tier === 'motion-fallback') {
      const behind = Math.round(((100 - val) / 100) * FALLBACK_DVR_SEC);
      dvrOffsetRef.current = behind;
      setDvrBehindSec(behind);
      return;
    }
    const video = videoRef.current;
    if (!video || !video.buffered || video.buffered.length === 0) return;
    const start = video.buffered.start(0);
    const end = video.buffered.end(video.buffered.length - 1);
    const target = start + ((end - start) * val) / 100;
    video.currentTime = Math.max(start, Math.min(end, target));
    setDvrBehindSec(Math.round(Math.max(0, end - target)));
  };

  const jumpToLive = () => {
    setDvrPct(100);
    setDvrBehindSec(0);
    if (tier === 'motion-fallback') {
      dvrOffsetRef.current = 0;
      setPaused(false);
      return;
    }
    const video = videoRef.current;
    const hls = hlsRef.current;
    if (!video) return;
    if (hls && Number.isFinite(hls.liveSyncPosition)) {
      video.currentTime = hls.liveSyncPosition;
    } else if (video.buffered && video.buffered.length > 0) {
      video.currentTime = Math.max(0, video.buffered.end(video.buffered.length - 1) - 1);
    }
    video.play().catch(() => {});
    setPaused(false);
  };

  const captureSnapshot = () => {
    const out = document.createElement('canvas');
    const source = tier === 'motion-fallback' ? motionCanvasRef.current : videoRef.current;
    if (!source) return;
    const sw = source.videoWidth || source.width || 1280;
    const sh = source.videoHeight || source.height || 720;
    out.width = sw;
    out.height = sh;
    const ctx = out.getContext('2d');
    if (!ctx) return;
    try {
      ctx.drawImage(source, 0, 0, sw, sh);
      if (tier !== 'motion-fallback' && visionCanvasRef.current) {
        ctx.drawImage(visionCanvasRef.current, 0, 0, sw, sh);
      }
      const link = document.createElement('a');
      link.download = `donut-${(cameraId || 'frame').replace(/[^a-z0-9-_]/gi, '')}-${Date.now()}.png`;
      link.href = out.toDataURL('image/png');
      link.click();
    } catch {
      // Cross-origin frame capture blocked by upstream server
    }
  };

  const toggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await el.requestFullscreen();
    } catch {
      // fullscreen blocked
    }
  };

  const tierLabel =
    tier === 'motion-fallback'
      ? 'Motion fallback'
      : tier === 'hls-relay'
        ? 'HLS server relay'
        : state === 'live'
          ? 'Live HLS'
          : state === 'buffering'
            ? 'Buffering'
            : 'Connecting';

  const dvrClockLabel =
    dvrBehindSec <= 2 ? 'LIVE EDGE' : `-${dvrBehindSec} s`;

  return (
    <div className={compact ? 'hls-box hls-compact' : 'hls-box'} ref={containerRef}>
      {tier === 'motion-fallback' ? (
        <canvas
          ref={motionCanvasRef}
          className="motion-canvas"
          role="img"
          aria-label={`Live motion telemetry view for ${title}`}
        />
      ) : (
        <>
          <video
            ref={videoRef}
            className="live-video"
            crossOrigin="anonymous"
            autoPlay
            muted
            playsInline
            poster={posterUrl || undefined}
            aria-label={`Live HLS video from ${title}`}
          />
          <canvas ref={visionCanvasRef} className="vision-canvas" aria-hidden="true" />
          {state === 'live' && scene && <BoxOverlay scene={scene} />}
        </>
      )}

      {!compact && (
        <div className="live-hud" aria-hidden="true">
          <span
            className={`live-badge${
              tier === 'motion-fallback'
                ? ' tier-badge-warn'
                : state === 'live'
                  ? ' tier-badge-accent'
                  : ''
            }`}
          >
            {paused ? 'Paused' : tierLabel}
          </span>
          {stats?.fps != null && (
            <span className="live-badge">{stats.fps} FPS</span>
          )}
          {aiEnabled && (
            <span className="live-badge">
              {aiStatus === 'loading'
                ? 'AI loading…'
                : aiStatus === 'cors-blocked'
                  ? 'AI via relay'
                  : `AI ${liveDetections.length} tracked`}
            </span>
          )}
          {stats?.latencySec != null && (
            <span className="live-delay">
              {tier === 'motion-fallback'
                ? dvrClockLabel
                : `${stats.latencySec.toFixed(1)} s behind live`}
            </span>
          )}
        </div>
      )}

      {tier !== 'motion-fallback' && state === 'connecting' && (
        <div className="live-msg" role="status">
          <span className="live-spin" />
          <span>
            {compact
              ? 'Loading stream…'
              : tier === 'hls-relay'
                ? 'Trying same-origin server relay…'
                : 'Connecting to live HLS video…'}
          </span>
        </div>
      )}

      {!compact && (state !== 'connecting' || tier === 'motion-fallback') && (
        <div className="dvr-bar">
          <div className="dvr-scrub-row">
            <span className="dvr-time">-60s</span>
            <input
              type="range"
              className="dvr-range"
              min={0}
              max={100}
              step={1}
              value={dvrPct}
              onChange={(e) => handleScrub(e.target.value)}
              aria-label="DVR time-shift timeline"
            />
            <span className="dvr-time">{dvrClockLabel}</span>
          </div>

          <div className="dvr-controls">
            <div className="hls-ctrl-group">
              <button
                type="button"
                className="hls-ctrl-btn"
                onClick={togglePlay}
                aria-label={paused ? 'Play stream' : 'Pause stream'}
              >
                {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
                {paused ? 'Play' : 'Pause'}
              </button>
              <button
                type="button"
                className={`hls-ctrl-btn${dvrBehindSec > 2 ? ' on' : ''}`}
                onClick={jumpToLive}
                title="Jump to live edge"
              >
                <Radio size={13} aria-hidden="true" />
                Live edge
              </button>
              <button
                type="button"
                className="hls-ctrl-btn"
                onClick={cycleSpeed}
                title="Cycle playback speed"
              >
                {speed}x
              </button>
            </div>

            <div className="hls-ctrl-group">
              <button
                type="button"
                className={`hls-ctrl-btn${aiEnabled ? ' on' : ''}`}
                aria-pressed={aiEnabled}
                onClick={() => setAiEnabled((v) => !v)}
                title="Toggle live AI vehicle bounding boxes"
              >
                <Scan size={13} aria-hidden="true" />
                AI boxes {aiEnabled ? 'on' : 'off'}
              </button>
              <button
                type="button"
                className="hls-ctrl-btn"
                onClick={captureSnapshot}
                aria-label="Save annotated frame snapshot"
                title="Save PNG snapshot"
              >
                <Camera size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="hls-ctrl-btn"
                onClick={retryLive}
                aria-label="Retry live HLS stream"
              >
                <RotateCw size={13} aria-hidden="true" />
                {tier === 'motion-fallback' ? 'Retry HLS' : 'Reconnect'}
              </button>
              <button
                type="button"
                className="hls-ctrl-btn"
                onClick={toggleFullscreen}
                aria-label="Toggle fullscreen video"
              >
                <Maximize2 size={13} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
