// Formatting and small domain helpers shared by the views.

const INTERSTATES = new Set(['5', '8', '10', '15', '40', '80', '105', '110', '205', '210', '280', '380',
  '405', '505', '580', '605', '680', '710', '780', '805', '880', '980']);
const LOWER = new Set(['AT', 'OF', 'AND', 'TO', 'ON']);

/** "FRE-5-AT MANNING AVE" -> "I-5 at Manning Ave"; other names pass through. */
export function camTitle(cam) {
  const m = /^[A-Z]{3}-(\d+)-(.+)$/.exec(cam?.name || '');
  if (!m) return cam?.name || 'Camera';
  const route = INTERSTATES.has(m[1]) ? `I-${m[1]}` : `SR-${m[1]}`;
  const rest = m[2].split(/\s+/).map(w =>
    LOWER.has(w) ? w.toLowerCase() : /[/\d]/.test(w) ? w : w[0] + w.slice(1).toLowerCase()).join(' ');
  return `${route} ${rest}`;
}

/** "FRE-5-AT MANNING AVE" -> { code: "I-5", num: "5", kind: "interstate" } */
export function camRoute(cam) {
  const fromField = typeof cam?.route === 'string' ? cam.route.trim() : '';
  const fromName = /^[A-Z]{3}-(\d+)-/.exec(cam?.name || '');
  const fromDesc = /\b(I|SR)-(\d+)\b/i.exec(cam?.description || '');
  if (fromField) {
    const m = /^(I|SR|US)-?(\d+)$/i.exec(fromField);
    if (m) {
      const kind = m[1].toUpperCase() === 'I' ? 'interstate' : 'state';
      return { code: `${m[1].toUpperCase()}-${m[2]}`, num: m[2], kind };
    }
  }
  if (fromName) {
    const n = fromName[1];
    const kind = INTERSTATES.has(n) ? 'interstate' : 'state';
    return { code: kind === 'interstate' ? `I-${n}` : `SR-${n}`, num: n, kind };
  }
  if (fromDesc) {
    const kind = fromDesc[1].toUpperCase() === 'I' ? 'interstate' : 'state';
    return { code: `${fromDesc[1].toUpperCase()}-${fromDesc[2]}`, num: fromDesc[2], kind };
  }
  return null;
}

export function camSubtitle(cam) {
  if (!cam) return '';
  return cam.description || cam.location || '';
}

export function ago(iso, now = Date.now()) {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now - new Date(iso)) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export const clock = (iso) =>
  new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export const dayTime = (iso) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? clock(iso)
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

export const num = (n) => (n == null ? '—' : Number(n).toLocaleString());

/** Parse "9 vehicles (...) | 2× red car, 1× white truck" into [{n, label}]. */
export function mixFromReasoning(reasoning) {
  const tail = (reasoning || '').split('|')[1];
  if (!tail) return [];
  return tail.split(',').map(s => /(\d+)\s*×\s*(.+)/.exec(s.trim())).filter(Boolean)
    .map(m => ({ n: Number(m[1]), label: m[2] }));
}

/** Traffic state for a vehicle count against the analyzer thresholds. */
export function flow(count, settings) {
  if (count == null) return { key: 'none', label: 'No data' };
  if (settings && count >= settings.traffic_jam_min) return { key: 'jam', label: 'Traffic jam' };
  if (settings && count >= settings.heavy_traffic_min) return { key: 'heavy', label: 'Heavy traffic' };
  return { key: 'normal', label: 'Normal flow' };
}

/** Plain-language camera health. tone: good | bad | idle */
export function health(cam, now = Date.now()) {
  if (!cam) return { tone: 'idle', label: 'Unknown' };
  switch (cam.status) {
    case 'online': return { tone: 'good', label: 'Live' };
    case 'inactive': return { tone: 'idle', label: 'Not monitoring' };
    case 'error': return { tone: 'bad', label: friendlyError(cam.last_error) };
    default:
      return { tone: 'bad', label: cam.last_seen_at ? `No frames since ${ago(cam.last_seen_at, now)}` : 'Waiting for first frame' };
  }
}

export function friendlyError(err) {
  const e = (err || '').toLowerCase();
  if (!e) return 'Stream error';
  if (e.includes('unsupported')) return 'Stream URL needs fixing';
  if (e.includes('could not open') || e.includes('timeout') || e.includes('timed out')) return 'Can’t reach stream';
  if (e.includes('read')) return 'Stream stopped sending frames';
  return err.length > 48 ? `${err.slice(0, 46)}…` : err;
}

/** A question a person can answer about a flagged detection. */
export function reviewQuestion(d) {
  const a = (d.anomalies || []).join(' ').toLowerCase();
  if (a.includes('pedestrian') || a.includes('person')) return { tag: 'Pedestrian', q: 'Is there really a person in the roadway?' };
  if (a.includes('jam')) return { tag: 'Traffic jam', q: `Is traffic really jammed here? (${d.vehicle_count ?? '?'} vehicles)` };
  if (a.includes('heavy')) return { tag: 'Heavy traffic', q: `Is traffic really heavy here? (${d.vehicle_count ?? '?'} vehicles)` };
  if (a.includes('stopped') || a.includes('stalled')) return { tag: 'Stopped vehicle', q: 'Is a vehicle really stopped here?' };
  return { tag: d.alert_level === 'red' ? 'Red alert' : 'Alert', q: `Is this right? “${d.anomalies?.[0] || d.alert_level}”` };
}

export const initials = (name) => (name || '?').trim()[0].toUpperCase();

/** "2 live · 2 every 15 s": what the analyzer is doing, from what it reported, not what it was told. */
export function runStateLabel(settings, cameras) {
  if (settings.paused) return 'Analyzer paused';
  const live = settings.live_cameras ?? 0;
  const active = (cameras || []).filter(c => c.is_active !== false).length;
  const rest = Math.max(0, active - live);
  if (!live) return `Analyzing every ${settings.interval_sec} s`;
  return rest ? `${live} live · ${rest} every ${settings.interval_sec} s` : `${live} live`;
}
