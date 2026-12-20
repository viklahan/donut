import React from 'react';
import { browserDelayMs, HISTORY } from './LiveView';
import { fmtDelay } from '../liveness';

/** 60 s of the browser-side delay as a line. Gaps (no measurement) are skipped. */
export function sparkPoints(history, w = 240, h = 44) {
  const vals = history.map(browserDelayMs);
  const known = vals.filter(v => v != null);
  if (known.length < 2) return null;
  const top = Math.max(50, ...known) * 1.15;
  const step = w / (HISTORY - 1);
  const off = HISTORY - vals.length; // newest sample sits at the right edge
  return vals.map((v, i) => (v == null ? null : `${((off + i) * step).toFixed(1)},${(h - (v / top) * h).toFixed(1)}`))
    .filter(Boolean).join(' ');
}

const ms = v => (v == null ? '—' : `${v} ms`);

/** The live picture's numbers, beside it. Everything shown is measured in this browser. */
export function SignalPanel({ signal }) {
  const s = signal?.stats;
  const live = signal?.state === 'live';
  const delay = live ? browserDelayMs(s) : null;
  const pts = live ? sparkPoints(signal.history || []) : null;
  return (
    <section className="tele" aria-labelledby="sig-h">
      <div className="tele-head">
        <h3 id="sig-h">Signal</h3>
        <span className={`tele-state tele-${signal?.state || 'connecting'}`}>
          {live ? 'WebRTC live' : signal?.state === 'failed' ? 'Disconnected' : 'Connecting'}
        </span>
      </div>
      <div className="tele-big">
        <span className="tele-num">{delay ?? '—'}</span><span className="tele-unit">ms</span>
      </div>
      <p className="tele-cap">Delay this browser can measure</p>
      <svg className="spark" viewBox="0 0 240 44" preserveAspectRatio="none" role="img"
           aria-label="Browser-side delay over the last 60 seconds">
        {pts && <polyline points={pts} />}
      </svg>
      <dl className="tele-grid">
        <div><dt>Jitter buffer</dt><dd>{ms(live ? s?.bufferMs : null)}</dd></div>
        <div><dt>Decode</dt><dd>{ms(live ? s?.decodeMs : null)}</dd></div>
        <div><dt>Network RTT</dt><dd>{ms(live ? s?.rttMs : null)}</dd></div>
        <div><dt>Frame rate</dt><dd>{live && s?.fps != null ? `${s.fps} fps` : '—'}</dd></div>
        <div><dt>Bitrate</dt><dd>{live && s?.kbps != null ? `${(s.kbps / 1000).toFixed(1)} Mb/s` : '—'}</dd></div>
        <div><dt>Dropped</dt><dd className={s?.dropped ? 'tone-warn' : ''}>{live && s ? s.dropped : '—'}</dd></div>
        <div><dt>Picture</dt><dd>{live && s?.width ? `${s.width}×${s.height}` : '—'}</dd></div>
        <div><dt>Codec</dt><dd>{live && s?.codec ? s.codec : '—'}</dd></div>
      </dl>
      <p className="tele-note">
        Jitter buffer + decode + half the network round trip. The camera’s own encode time isn’t
        visible to the browser, so true glass-to-glass is a little higher.
      </p>
    </section>
  );
}

/** 60 s of HLS live latency in seconds as a sparkline. */
function hlsSparkPoints(history, w = 240, h = 44) {
  const vals = (history || []).map((s) => s?.latencySec ?? null);
  const known = vals.filter((v) => v != null);
  if (known.length < 2) return null;
  const top = Math.max(5, ...known) * 1.15;
  const step = w / (HISTORY - 1);
  const off = HISTORY - vals.length;
  return vals
    .map((v, i) => (v == null ? null : `${((off + i) * step).toFixed(1)},${(h - (v / top) * h).toFixed(1)}`))
    .filter(Boolean)
    .join(' ');
}

/** For HLS sources: displays real measured browser playback stats when streaming live, falling back to segment estimate. */
export function HlsPanel({ delay, signal }) {
  const s = signal?.stats;
  const state = signal?.state || 'idle';
  const live = state === 'live' || state === 'buffering';
  const pts = live ? hlsSparkPoints(signal?.history || []) : null;
  const text = fmtDelay(delay);

  const stateLabel =
    state === 'live'
      ? 'HLS live video'
      : state === 'buffering'
        ? 'HLS buffering'
        : state === 'connecting'
          ? 'HLS connecting'
          : state === 'fallback'
            ? 'Snapshot fallback'
            : 'HLS stream';

  const stateClass =
    state === 'live'
      ? 'tele-live'
      : state === 'fallback'
        ? 'tele-warn'
        : '';

  const headlineNum =
    live && s?.latencySec != null
      ? s.latencySec.toFixed(1)
      : delay
        ? `${Math.round(delay.min)}–${delay.typical}`
        : '—';

  return (
    <section className="tele" aria-labelledby="sig-h">
      <div className="tele-head">
        <h3 id="sig-h">Stream</h3>
        <span className={`tele-state ${stateClass}`}>{stateLabel}</span>
      </div>
      <div className={`tele-big${state === 'fallback' ? ' tone-warn' : ''}`}>
        <span className="tele-num">{headlineNum}</span>
        <span className="tele-unit">s</span>
      </div>
      <p className="tele-cap">
        {live && s?.latencySec != null
          ? 'Measured delay behind live edge'
          : text || (state === 'connecting' ? 'Connecting to HLS playlist…' : 'HLS segment delay')}
      </p>
      {live && (
        <svg
          className="spark"
          viewBox="0 0 240 44"
          preserveAspectRatio="none"
          role="img"
          aria-label="HLS live latency over the last 60 seconds"
        >
          {pts && <polyline points={pts} />}
        </svg>
      )}
      {live && s && (
        <dl className="tele-grid">
          <div><dt>Picture</dt><dd>{s.width && s.height ? `${s.width}×${s.height}` : '—'}</dd></div>
          <div><dt>Frame rate</dt><dd>{s.fps != null ? `${s.fps} fps` : '—'}</dd></div>
          <div><dt>Bitrate</dt><dd>{s.kbps != null ? `${(s.kbps / 1000).toFixed(1)} Mb/s` : '—'}</dd></div>
          <div><dt>Buffer ahead</dt><dd>{s.bufferSec != null ? `${s.bufferSec.toFixed(1)} s` : '—'}</dd></div>
          <div><dt>Segment size</dt><dd>{s.targetDuration != null ? `${s.targetDuration} s` : delay?.target ? `${delay.target} s` : '—'}</dd></div>
          <div><dt>Dropped</dt><dd className={s.dropped ? 'tone-warn' : ''}>{s.dropped ?? '—'}</dd></div>
        </dl>
      )}
      <p className="tele-note">
        {state === 'fallback'
          ? 'Live video could not connect from this network; refreshing JPEG stills every 10 seconds.'
          : s?.targetDuration || delay?.target
            ? `Streaming live H.264 video in ${s?.targetDuration || delay.target} s HLS segments directly in your browser.`
            : 'Streaming live HLS video directly in your browser. RTSP bench cameras use WebRTC.'}
      </p>
    </section>
  );
}
