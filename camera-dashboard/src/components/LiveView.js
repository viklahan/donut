import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCw, VideoOff } from 'lucide-react';
import { api } from '../api';

const ICE_WAIT_MS = 2000;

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
  let rtp = null; let pair = null;
  report.forEach(s => {
    if (s.type === 'inbound-rtp' && s.kind === 'video') rtp = s;
    if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s;
  });
  if (!rtp) return { next: prev, stats: null };
  const d = (k) => (prev ? (rtp[k] || 0) - (prev[k] || 0) : 0);
  const emitted = d('jitterBufferEmittedCount');
  const decoded = d('framesDecoded');
  const stats = {
    fps: rtp.framesPerSecond ?? null,
    width: rtp.frameWidth ?? null,
    height: rtp.frameHeight ?? null,
    bufferMs: emitted > 0 ? Math.round((1000 * d('jitterBufferDelay')) / emitted) : null,
    decodeMs: decoded > 0 ? Math.round((1000 * d('totalDecodeTime')) / decoded) : null,
    rttMs: pair && pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null,
    dropped: rtp.framesDropped ?? 0,
    kbps: prev ? Math.round((8 * d('bytesReceived')) / 1000) : null,
  };
  return { next: rtp, stats };
}

export default function LiveView({ cameraId, title }) {
  const video = useRef(null);
  const [state, setState] = useState('connecting'); // connecting | live | failed
  const [error, setError] = useState(null);
  const [stats, setStats] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(a => a + 1), []);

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
    setState('connecting'); setError(null); setStats(null);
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
          if (!closed && r.stats) setStats(r.stats);
        }, 1000);
      } catch (e) {
        if (!closed) { setState('failed'); setError(e.message); }
      }
    })();
    return () => { closed = true; clearInterval(timer); pc.close(); };
  }, [cameraId, attempt]);

  return (
    <div className="live">
      <video ref={video} className="live-video" autoPlay muted playsInline
             aria-label={`Live video from ${title}`} />
      {state === 'live' && <span className="live-badge"><span className="dot" />Live · WebRTC</span>}
      {state === 'connecting' && <div className="live-msg" role="status">Connecting to the camera…</div>}
      {state === 'failed' && (
        <div className="live-msg live-msg-bad" role="alert">
          <VideoOff size={24} aria-hidden="true" />
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={retry}><RotateCw size={14} aria-hidden="true" />Retry</button>
        </div>
      )}
      {stats && state === 'live' && (
        <dl className="live-stats" aria-label="Live stream numbers from this browser">
          <div><dt>Frames</dt><dd>{stats.fps != null ? `${stats.fps} fps` : '—'}</dd></div>
          <div><dt>Buffer</dt><dd>{stats.bufferMs != null ? `${stats.bufferMs} ms` : '—'}</dd></div>
          <div><dt>Decode</dt><dd>{stats.decodeMs != null ? `${stats.decodeMs} ms` : '—'}</dd></div>
          <div><dt>Network RTT</dt><dd>{stats.rttMs != null ? `${stats.rttMs} ms` : '—'}</dd></div>
          <div><dt>Bitrate</dt><dd>{stats.kbps != null ? `${(stats.kbps / 1000).toFixed(1)} Mbps` : '—'}</dd></div>
          <div><dt>Dropped</dt><dd>{stats.dropped}</dd></div>
          <div><dt>Picture</dt><dd>{stats.width ? `${stats.width}×${stats.height}` : '—'}</dd></div>
        </dl>
      )}
    </div>
  );
}
