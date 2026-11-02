import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';

const RANGES = [
  { id: '24h', label: '24 h', hours: 24, bucket: 60 },
  { id: '7d', label: '7 d', hours: 24 * 7, bucket: 360 },
  { id: '14d', label: '14 d', hours: 24 * 14, bucket: 720 },
];
const H = 220, PAD = { t: 12, r: 12, b: 26, l: 34 };

function niceMax(v) {
  if (v <= 5) return 5;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map(m => m * p).find(m => m >= v);
}

function tickLabel(t, range) {
  const d = new Date(t);
  return range === '24h'
    ? d.toLocaleTimeString([], { hour: 'numeric' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function bucketLabel(t, range) {
  const d = new Date(t);
  const opts = range === '24h' ? { hour: 'numeric', minute: '2-digit' }
    : { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric' };
  return d.toLocaleString([], opts);
}

/** Average vehicles in frame per bucket, one series, with alert buckets shaded. */
export default function TrafficChart({ cameraId, heavy, run }) {
  const [range, setRange] = useState('24h');
  const [series, setSeries] = useState(null);
  const [hover, setHover] = useState(null);
  const [width, setWidth] = useState(800);
  const [showTable, setShowTable] = useState(false);
  const box = useRef();

  useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let live = true;
    const r = RANGES.find(x => x.id === range);
    const load = () => run(() => api(`/stats/series?hours=${r.hours}&bucket_min=${r.bucket}${cameraId ? `&camera_id=${cameraId}` : ''}`))
      .then(s => { if (live && s) setSeries(s); });
    setSeries(null);
    load();
    const id = setInterval(load, 60000);
    return () => { live = false; clearInterval(id); };
  }, [range, cameraId, run]);

  const g = useMemo(() => {
    if (!series?.length) return null;
    const iw = width - PAD.l - PAD.r, ih = H - PAD.t - PAD.b;
    const peak = Math.max(0, ...series.map(p => p.avg_vehicles ?? 0));
    const top = niceMax(peak);
    const x = i => PAD.l + (series.length === 1 ? iw / 2 : (i * iw) / (series.length - 1));
    const y = v => PAD.t + ih - (v / top) * ih;
    let line = '', area = '', run0 = null;
    series.forEach((p, i) => {
      if (p.avg_vehicles == null) {
        if (run0 !== null) { area += `L${x(i - 1)} ${y(0)}Z`; run0 = null; }
        return;
      }
      const cmd = run0 === null ? 'M' : 'L';
      if (run0 === null) { run0 = i; area += `M${x(i)} ${y(0)}L${x(i)} ${y(p.avg_vehicles)}`; }
      else area += `L${x(i)} ${y(p.avg_vehicles)}`;
      line += `${cmd}${x(i)} ${y(p.avg_vehicles)}`;
    });
    if (run0 !== null) area += `L${x(series.length - 1)} ${y(0)}Z`;
    const step = series.length > 1 ? iw / (series.length - 1) : iw;
    const bands = series.map((p, i) => ({ i, p })).filter(b => b.p.alerts > 0)
      .map(b => ({ x: x(b.i) - step / 2, w: step, n: b.p.alerts, i: b.i }));
    const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => Math.round(f * (series.length - 1)));
    const peakMax = Math.max(0, ...series.map(p => p.max_vehicles ?? 0));
    const alertTotal = series.reduce((s, p) => s + p.alerts, 0);
    return { iw, ih, top, x, y, line, area, bands, ticks, peakMax, alertTotal, step };
  }, [series, width]);

  const onMove = (e) => {
    if (!g) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const i = Math.round(((px - PAD.l) / g.iw) * (series.length - 1));
    setHover(Math.min(series.length - 1, Math.max(0, i)));
  };

  const hp = hover != null && series ? series[hover] : null;
  const rangeLabel = RANGES.find(r => r.id === range).label;

  return (
    <section className="card chart-card" aria-labelledby="chart-h">
      <div className="card-head">
        <h2 id="chart-h">Traffic over the last {rangeLabel.replace(' h', ' hours').replace(' d', ' days')}</h2>
        <div className="seg" role="group" aria-label="Time range">
          {RANGES.map(r => (
            <button key={r.id} className={range === r.id ? 'on' : ''} aria-pressed={range === r.id}
                    onClick={() => setRange(r.id)}>{r.label}</button>
          ))}
        </div>
      </div>

      <div ref={box} className="chart-box" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {!series && <div className="chart-empty" style={{ height: H }}>Loading…</div>}
        {series && !g && <div className="chart-empty" style={{ height: H }}>No detections in this range yet.</div>}
        {g && (
          <svg width={width} height={H} role="img"
               aria-label={`Average vehicles in frame, ${rangeLabel}. Peak ${g.peakMax} vehicles; ${g.alertTotal} flagged detections.`}>
            {[0, 0.5, 1].map(f => (
              <g key={f}>
                <line x1={PAD.l} x2={width - PAD.r} y1={g.y(f * g.top)} y2={g.y(f * g.top)}
                      className={f === 0 ? 'ax-base' : 'ax-grid'} />
                <text x={PAD.l - 8} y={g.y(f * g.top) + 4} className="ax-label" textAnchor="end">{f * g.top}</text>
              </g>
            ))}
            {g.bands.map(b => (
              <rect key={b.i} x={b.x} y={PAD.t} width={Math.max(2, b.w - 2)} height={g.ih} className="alert-band" />
            ))}
            {heavy && heavy <= g.top && (
              <g>
                <line x1={PAD.l} x2={width - PAD.r} y1={g.y(heavy)} y2={g.y(heavy)} className="ax-threshold" />
                <text x={width - PAD.r} y={g.y(heavy) - 6} textAnchor="end" className="ax-label">Heavy ({heavy})</text>
              </g>
            )}
            <path d={g.area} className="series-area" />
            <path d={g.line} className="series-line" />
            {g.ticks.map((i, k) => (
              <text key={k} x={g.x(i)} y={H - 6} className="ax-label"
                    textAnchor={k === 0 ? 'start' : k === g.ticks.length - 1 ? 'end' : 'middle'}>
                {k === g.ticks.length - 1 ? 'Now' : tickLabel(series[i].t, range)}
              </text>
            ))}
            {hp && (
              <g>
                <line x1={g.x(hover)} x2={g.x(hover)} y1={PAD.t} y2={PAD.t + g.ih} className="crosshair" />
                {hp.avg_vehicles != null && (
                  <circle cx={g.x(hover)} cy={g.y(hp.avg_vehicles)} r="5" className="series-dot" />
                )}
              </g>
            )}
          </svg>
        )}
        {g && hp && (
          <div className="tip" style={{
            left: Math.min(width - 190, Math.max(0, g.x(hover) + 12)), top: 8,
          }}>
            <div className="tip-h">{bucketLabel(hp.t, range)}</div>
            <div><b>{hp.avg_vehicles ?? '—'}</b> avg vehicles</div>
            <div><b>{hp.max_vehicles ?? '—'}</b> peak in frame</div>
            <div><b>{hp.detections}</b> frames analysed</div>
            {hp.alerts > 0 && <div className="tip-alert"><b>{hp.alerts}</b> flagged</div>}
          </div>
        )}
      </div>

      {g && (
        <div className="chart-foot">
          <span className="key"><span className="key-line" />Average vehicles in frame</span>
          <span className="key"><span className="key-band" />Flagged by the model</span>
          <span className="muted">
            Peak {g.peakMax} vehicles.{heavy && g.peakMax < heavy ? ` The heavy-traffic threshold (${heavy}) wasn’t reached.` : ''}
          </span>
          <button className="link-btn" onClick={() => setShowTable(s => !s)} aria-expanded={showTable}>
            {showTable ? 'Hide table' : 'Show as table'}
          </button>
        </div>
      )}
      {showTable && series && (
        <div className="table-scroll">
          <table className="data-table">
            <thead><tr><th>From</th><th>Avg vehicles</th><th>Peak</th><th>Frames</th><th>Flagged</th></tr></thead>
            <tbody>
              {[...series].reverse().map(p => (
                <tr key={p.t}><td>{bucketLabel(p.t, range)}</td><td>{p.avg_vehicles ?? '—'}</td>
                  <td>{p.max_vehicles ?? '—'}</td><td>{p.detections}</td><td>{p.alerts}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
