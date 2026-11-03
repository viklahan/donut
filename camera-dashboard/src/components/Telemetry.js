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
          {live ? 'WebRTC · live' : signal?.state === 'failed' ? 'Disconnected' : 'Connecting'}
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

/** For HLS sources: the delay is set by the source's segments, not by Donut. */
export function HlsPanel({ delay }) {
  const text = fmtDelay(delay);
  return (
    <section className="tele" aria-labelledby="sig-h">
      <div className="tele-head">
        <h3 id="sig-h">Signal</h3>
        <span className="tele-state tele-warn">HLS · delayed</span>
      </div>
      <div className="tele-big tone-warn">
        <span className="tele-num">{delay ? `${Math.round(delay.min)}–${delay.typical}` : '—'}</span><span className="tele-unit">s</span>
      </div>
      <p className="tele-cap">{text || 'Checking the stream…'}</p>
      <p className="tele-note">
        {delay
          ? `This source publishes ${delay.target} s segments. A player can’t show a segment until it’s finished, and most start three segments back. It’s a public feed; Donut can’t make it faster.`
          : 'HLS sources run seconds behind by design. Bench cameras on RTSP play live.'}
      </p>
    </section>
  );
}
