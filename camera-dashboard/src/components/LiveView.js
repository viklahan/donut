import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCw, VideoOff } from 'lucide-react';
import { api } from '../api';

const ICE_WAIT_MS = 2000;
export const HISTORY = 60; // seconds of stats kept for the sparkline

/** Wait until the browser has listed its LAN candidates (no trickle; go2rtc wants one offer). */
function iceGathered(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { pc.removeEventListener('icegatheringstatechange', check); resolve(); };
    const check = () => { if (pc.iceGatheringState === 'complete') done(); };
    pc.addEventListener('icegatheringstatechange', check);
    setTimeout(done, ICE_WAIT_MS);
  });
}

/**
 * Read the receiver's own numbers once a second. Every figure is the browser's WebRTC
 * stats for this stream; buffer and decode are averages over the last second only.
 */
export function readStats(report, prev) {
  let rtp = null; let pair = null; const codecs = new Map();
  report.forEach(s => {
    if (s.type === 'inbound-rtp' && s.kind === 'video') rtp = s;
    if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s;
    if (s.type === 'codec') codecs.set(s.id, s.mimeType);
  });
  if (!rtp) return { next: prev, stats: null };
  const d = (k) => (prev ? (rtp[k] || 0) - (prev[k] || 0) : 0);
  const emitted = d('jitterBufferEmittedCount');
  const decoded = d('framesDecoded');
  const mime = codecs.get(rtp.codecId);
  const stats = {
    fps: rtp.framesPerSecond ?? null,
    width: rtp.frameWidth ?? null,
    height: rtp.frameHeight ?? null,
    bufferMs: emitted > 0 ? Math.round((1000 * d('jitterBufferDelay')) / emitted) : null,
    decodeMs: decoded > 0 ? Math.round((1000 * d('totalDecodeTime')) / decoded) : null,
    rttMs: pair && pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null,
    dropped: rtp.framesDropped ?? 0,
    kbps: prev ? Math.round((8 * d('bytesReceived')) / 1000) : null,
    codec: mime ? mime.replace(/^video\//i, '') : null,
  };
  return { next: rtp, stats };
}

/**
 * What this browser can see of the delay: jitter buffer + decode + one-way network
 * (half the round trip). Camera encode time is invisible here, so this is a floor,
 * not glass-to-glass. Null until buffer and decode have both been measured.
 */
export function browserDelayMs(s) {
  if (!s || s.bufferMs == null || s.decodeMs == null) return null;
  return s.bufferMs + s.decodeMs + (s.rttMs != null ? Math.round(s.rttMs / 2) : 0);
}

/**
 * Live WebRTC video for one camera. The numbers are reported up through onSignal
 * ({ state, error, stats, history }) so the page can lay them out beside the picture.
 */
/** Detection boxes over the picture. viewBox is the analyzed frame, and "meet" letterboxes
 *  exactly like the video's object-fit: contain, so boxes land on what they describe. */
export function BoxOverlay({ scene }) {
  if (!scene || !scene.frame_width || !scene.boxes?.length) return null;
  const { frame_width: w, frame_height: h } = scene;
  const fs = Math.round(Math.max(w, h) / 48); // ~2% of the frame: readable at any display size
  return (
    <svg className="live-boxes" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      {scene.boxes.map(([label, conf, x1, y1, x2, y2], i) => (
        <g key={i}>
          <rect x={x1 * w} y={y1 * h} width={(x2 - x1) * w} height={(y2 - y1) * h} />
          <text x={x1 * w + fs / 3} y={Math.max(fs, y1 * h - fs / 3)} fontSize={fs} strokeWidth={fs / 5}>{label} {Math.round(conf * 100)}%</text>
        </g>
      ))}
    </svg>
  );
}

export default function LiveView({ cameraId, title, onSignal, scene }) {
  const video = useRef(null);
  const [state, setState] = useState('connecting'); // connecting | live | failed
  const [error, setError] = useState(null);
  const [stats, setStats] = useState(null);
  const [history, setHistory] = useState([]);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(a => a + 1), []);

  useEffect(() => { if (onSignal) onSignal({ state, error, stats, history }); }, [onSignal, state, error, stats, history]);

  useEffect(() => {
    let closed = false;
    let timer = null;
    const pc = new RTCPeerConnection();
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.ontrack = (e) => { if (video.current) video.current.srcObject = e.streams[0] || new MediaStream([e.track]); };
    pc.onconnectionstatechange = () => {
      if (closed) return;
      if (pc.connectionState === 'connected') setState('live');
      if (pc.connectionState === 'failed') { setState('failed'); setError('The video connection dropped.'); }
    };
    setState('connecting'); setError(null); setStats(null); setHistory([]);
    (async () => {
      try {
        await pc.setLocalDescription(await pc.createOffer());
        await iceGathered(pc);
        const { sdp } = await api(`/cameras/${cameraId}/live`, { method: 'POST', body: { sdp: pc.localDescription.sdp } });
        if (closed) return;
        await pc.setRemoteDescription({ type: 'answer', sdp });
        let prev = null;
        timer = setInterval(async () => {
          const r = readStats(await pc.getStats(), prev);
          prev = r.next;
          if (closed || !r.stats) return;
          setStats(r.stats);
          setHistory(h => [...h.slice(1 - HISTORY), r.stats]);
        }, 1000);
      } catch (e) {
        if (!closed) { setState('failed'); setError(e.message); }
      }
    })();
    return () => { closed = true; clearInterval(timer); pc.close(); };
  }, [cameraId, attempt]);

  const delay = state === 'live' ? browserDelayMs(stats) : null;
  return (
    <div className="live">
      <video ref={video} className="live-video" autoPlay muted playsInline
             aria-label={`Live video from ${title}`} />
      {state === 'live' && <BoxOverlay scene={scene} />}
      {state === 'live' && (
        <div className="live-hud" aria-hidden="true">
          <span className="live-badge"><span className="dot" />LIVE</span>
          {delay != null && <span className="live-delay">{delay} ms</span>}
        </div>
      )}
      {state === 'connecting' && <div className="live-msg" role="status"><span className="live-spin" />Connecting to the camera…</div>}
      {state === 'failed' && (
        <div className="live-msg live-msg-bad" role="alert">
          <VideoOff size={24} aria-hidden="true" />
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={retry}><RotateCw size={14} aria-hidden="true" />Retry</button>
        </div>
      )}
    </div>
  );
}
