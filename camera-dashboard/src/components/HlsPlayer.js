import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { Maximize2, Pause, Play, Radio, RotateCw } from 'lucide-react';
import { BoxOverlay, HISTORY } from './LiveView';

/**
 * Real live HLS video player powered by hls.js (with native Safari HLS fallback).
 * Streams moving H.264/HLS video directly from the camera's .m3u8 playlist,
 * measures real browser playback telemetry every second, and only falls back to
 * auto-refreshing snapshots if the video stream fails after automatic recovery.
 */
export default function HlsPlayer({
  cameraId,
  streamUrl,
  posterUrl,
  title,
  onSignal,
  scene,
  compact = false,
}) {
  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const hlsRef = useRef(null);

  const [state, setState] = useState('connecting'); // connecting | live | buffering | fallback
  const [error, setError] = useState('');
  const [paused, setPaused] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [useProxy, setUseProxy] = useState(false);
  const [stats, setStats] = useState(null);
  const [history, setHistory] = useState([]);
  const [snapTick, setSnapTick] = useState(() => Date.now());
  const [visible, setVisible] = useState(true);

  const retry = useCallback(() => {
    setUseProxy(false);
    setAttempt((a) => a + 1);
  }, []);

  // Push live telemetry up to parent (Telemetry HlsPanel)
  useEffect(() => {
    if (onSignal) {
      onSignal({ state, error, stats, history });
    }
  }, [onSignal, state, error, stats, history]);

  // Pause off-screen compact wall tiles to preserve CPU/network bandwidth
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
    if (!video || !compact || state !== 'live') return;
    if (!visible && !video.paused) {
      video.pause();
    } else if (visible && video.paused && !paused) {
      video.play().catch(() => {});
    }
  }, [visible, compact, state, paused]);

  // Refresh fallback still every 10 seconds when in fallback mode
  useEffect(() => {
    if (state !== 'fallback') return undefined;
    const t = setInterval(() => setSnapTick(Date.now()), 10000);
    return () => clearInterval(t);
  }, [state]);

  // Main HLS stream lifecycle
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamUrl) {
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

    const sourceUrl = useProxy && cameraId
      ? `/api/v1/cameras/${cameraId}/hls`
      : streamUrl;

    setState('connecting');
    setError('');
    setPaused(false);
    setStats(null);
    setHistory([]);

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
          const end = video.buffered.end(video.buffered.length - 1);
          bufferSec = Math.max(0, Math.round((end - video.currentTime) * 10) / 10);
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

    // If stream doesn't start playing within 12s, try proxy once (for non-CORS custom streams), else fallback
    connectGuard = setTimeout(() => {
      if (closed) return;
      if (!useProxy && cameraId) {
        setUseProxy(true);
      } else {
        setState('fallback');
        setError('Live HLS stream did not respond in time. Showing auto-refreshing snapshots.');
      }
    }, 12000);

    if (Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        liveSyncDurationCount: 2,
        liveMaxLatencyDurationCount: 5,
        maxLiveSyncPlaybackRate: 1.4,
        backBufferLength: compact ? 8 : 20,
        maxBufferLength: compact ? 10 : 24,
        manifestLoadingTimeOut: 9000,
        fragLoadingTimeOut: 10000,
        xhrSetup: (xhr) => {
          xhr.withCredentials = Boolean(useProxy);
        },
      });
      hlsRef.current = hls;

      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
        if (closed) return;
        const lvl = data?.levels?.[0];
        if (lvl?.videoCodec) {
          latestCodec = lvl.videoCodec.split('.')[0].toUpperCase();
        }
        video.play().catch(() => {
          // Autoplay blocked: stay ready for user click
        });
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
          if (!useProxy && cameraId) {
            setUseProxy(true);
            return;
          }
          if (connectGuard) clearTimeout(connectGuard);
          setState('fallback');
          setError('Live HLS stream is unreachable from this network. Showing auto-refreshing snapshots.');
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
          mediaRecoveries += 1;
          hls.recoverMediaError();
        } else {
          if (connectGuard) clearTimeout(connectGuard);
          setState('fallback');
          setError('Browser could not decode this HLS stream. Showing auto-refreshing snapshots.');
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
      if (connectGuard) clearTimeout(connectGuard);
      setState('fallback');
      setError('This browser does not support HLS video playback.');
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
  }, [streamUrl, cameraId, useProxy, attempt, compact]);

  const togglePlay = () => {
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

  const jumpToLive = () => {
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

  const posterSrc = posterUrl
    ? `${posterUrl}${posterUrl.includes('?') ? '&' : '?'}t=${snapTick}`
    : '';

  if (state === 'fallback') {
    return (
      <div className={compact ? 'hls-box hls-compact' : 'hls-box'} ref={containerRef}>
        {posterSrc ? (
          <img
            src={posterSrc}
            alt={`Snapshot from ${title}`}
            className="hls-fallback-img"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="live-msg live-msg-bad">
            <span>{error || 'Stream unavailable'}</span>
          </div>
        )}
        <div className="hls-hud-bottom">
          <span className="live-badge">Snapshot fallback (10 s)</span>
          <button type="button" className="hls-ctrl-btn" onClick={retry}>
            <RotateCw size={13} aria-hidden="true" />
            Retry video
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={compact ? 'hls-box hls-compact' : 'hls-box'} ref={containerRef}>
      <video
        ref={videoRef}
        className="live-video"
        autoPlay
        muted
        playsInline
        poster={posterSrc || undefined}
        aria-label={`Live HLS video from ${title}`}
      />
      {state === 'live' && scene && <BoxOverlay scene={scene} />}

      {!compact && (
        <div className="live-hud" aria-hidden="true">
          <span className="live-badge">
            {state === 'live' ? (paused ? 'Paused' : 'Live HLS') : state === 'buffering' ? 'Buffering' : 'Connecting'}
          </span>
          {stats?.width && stats?.height && (
            <span className="live-badge">{stats.width}×{stats.height}</span>
          )}
          {stats?.latencySec != null && (
            <span className="live-delay">{stats.latencySec.toFixed(1)} s behind live</span>
          )}
        </div>
      )}

      {state === 'connecting' && (
        <div className="live-msg" role="status">
          <span className="live-spin" />
          <span>{compact ? 'Loading stream…' : 'Connecting to live HLS video…'}</span>
        </div>
      )}

      {!compact && state !== 'connecting' && (
        <div className="hls-hud-bottom">
          <div className="hls-ctrl-group">
            <button
              type="button"
              className="hls-ctrl-btn"
              onClick={togglePlay}
              aria-label={paused ? 'Play live video' : 'Pause live video'}
            >
              {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
              {paused ? 'Play' : 'Pause'}
            </button>
            <button
              type="button"
              className="hls-ctrl-btn"
              onClick={jumpToLive}
              title="Jump to live edge"
            >
              <Radio size={13} aria-hidden="true" />
              Live edge
            </button>
          </div>
          <div className="hls-ctrl-group">
            <button
              type="button"
              className="hls-ctrl-btn"
              onClick={retry}
              aria-label="Reconnect stream"
            >
              <RotateCw size={13} aria-hidden="true" />
              Reconnect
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
      )}
    </div>
  );
}
