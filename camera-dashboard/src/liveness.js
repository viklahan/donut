// Liveness verdicts for the Cameras page: the probe result from
// POST /cameras/probe (or GET /cameras/{id}/probe) turned into what a row
// shows. The verdict and its reason come from the API; nothing here guesses.

export const STATUS = {
  live: { label: 'Live', tone: 'good' },
  stale: { label: 'Stale', tone: 'warn' },
  offline: { label: 'Offline', tone: 'bad' },
  checking: { label: 'Checking…', tone: 'idle' },
  unchecked: { label: 'Not checked', tone: 'idle' },
  failed: { label: 'Check failed', tone: 'idle' },
};

export const statusOf = (key) => STATUS[key] || STATUS.unchecked;

/** "412 ms" / "2.8 s" */
export function fmtMs(ms) {
  if (ms == null) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms.toLocaleString()} ms`;
}

/** Seconds as a short age: "40 s", "12 min", "3 h". */
export function fmtAge(sec) {
  if (sec == null) return null;
  if (sec < 60) return `${sec} s`;
  if (sec < 7200) return `${Math.round(sec / 60)} min`;
  return `${Math.round(sec / 3600)} h`;
}

const KIND = { hls: 'HLS', http: 'HTTP', rtsp: 'RTSP', unknown: 'Unknown' };

/**
 * One row's check state -> what the row displays.
 * check: undefined (never run) | { state: 'checking' } | { state: 'failed', error }
 *        | { state: 'done', probe }
 */
export function view(check) {
  if (!check) return { key: 'unchecked', reason: 'Not checked yet. Run a check to see whether this camera is live.' };
  if (check.state === 'checking') return { key: 'checking', reason: 'Fetching the latest still and probing the stream…' };
  if (check.state === 'failed') return { key: 'failed', reason: `The check couldn’t run: ${check.error}` };
  const p = check.probe;
  const s = p.stream || {};
  const t = p.thumbnail || null;
  return {
    key: p.verdict,
    reason: `${p.reason}.`,
    checkedAt: p.checked_at,
    kind: KIND[s.kind] || 'Unknown',
    resolution: s.resolution || null,
    latencyMs: s.ok ? s.latency_ms : null,
    streamError: s.ok ? null : s.error,
    thumbOk: t ? t.ok : null,
    thumbAge: t && t.ok ? fmtAge(t.age_sec) : null,
    thumbError: t && !t.ok ? t.error : null,
    delay: s.ok && s.delay_min_sec != null
      ? { min: s.delay_min_sec, typical: s.delay_typical_sec, target: s.target_sec } : null,
  };
}

/** '11–36 s behind live' from the playlist timing; null when the stream isn't HLS. */
export function fmtDelay(d) {
  if (!d) return null;
  const min = Math.round(d.min);
  return d.typical && d.typical > min ? `${min}–${d.typical} s behind live` : `at least ${min} s behind live`;
}

/** Median and p90 of the responding streams' latencies. */
export function quantiles(list) {
  const v = [...list].sort((a, b) => a - b);
  const q = (f) => (v.length ? v[Math.min(v.length - 1, Math.floor(f * v.length))] : null);
  return { median: q(0.5), p90: q(0.9) };
}

export const BINS = [[0, 300, '<300'], [300, 600, '–600'], [600, 1000, '–1 s'], [1000, 2000, '–2 s'], [2000, Infinity, '>2 s']];

export function histogram(list) {
  return BINS.map(([lo, hi, label]) => ({ label, n: list.filter((m) => m >= lo && m < hi).length }));
}

/** A conic-gradient for a ring chart: parts = [[count, cssColor], …]. */
export function ring(parts) {
  const total = parts.reduce((a, [n]) => a + n, 0) || 1;
  let at = 0;
  return `conic-gradient(${parts.map(([n, c]) => {
    const from = at; at += (n / total) * 360;
    return `${c} ${from.toFixed(1)}deg ${at.toFixed(1)}deg`;
  }).join(', ')})`;
}
