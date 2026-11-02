import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CameraOff, ChevronDown, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../api';
import { ago, camTitle, clock, health, num } from '../util';
import CameraRow, { StatusLabel } from '../components/CameraRow';
import { BINS, fmtMs, histogram, quantiles, ring, view } from '../liveness';

const PAGE = 20;
const CHECK_ALL_PARALLEL = 4; // the API itself allows 8 probes at once
const TONE_COLOR = { live: 'var(--good)', stale: 'var(--warn)', offline: 'var(--bad)', idle: 'var(--idle)' };

// Probe results outlive the view, so leaving the page and coming back keeps the verdicts.
const checks = new Map();
let lastFullCheck = null;

function EditRow({ c, run, onDone }) {
  const [f, setF] = useState({ name: c.name, rtsp_url: c.rtsp_url, location: c.location || '' });
  const save = async (e) => {
    e.preventDefault();
    const u = await run(() => api(`/cameras/${c.id}`, { method: 'PATCH', body: f }));
    if (u) onDone(true);
  };
  return (
    <form className="cam-edit" onSubmit={save}>
      <label className="field"><span>Name</span>
        <input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required /></label>
      <label className="field"><span>Location</span>
        <input value={f.location} onChange={e => setF({ ...f, location: e.target.value })} /></label>
      <label className="field field-wide"><span>Stream URL (HLS, RTSP or HTTP). Put credentials in the URL if the camera needs them.</span>
        <input value={f.rtsp_url} onChange={e => setF({ ...f, rtsp_url: e.target.value })} required
               placeholder="rtsp://user:pass@192.168.1.20:554/stream1" /></label>
      <div className="btn-row">
        <button type="submit" className="btn btn-primary">Save</button>
        <button type="button" className="btn" onClick={() => onDone(false)}>Cancel</button>
      </div>
    </form>
  );
}

function AddCustom({ run, onDone }) {
  const [f, setF] = useState({ name: '', rtsp_url: '', location: '' });
  const save = async (e) => {
    e.preventDefault();
    const u = await run(() => api('/cameras', { method: 'POST', body: f }));
    if (u) { setF({ name: '', rtsp_url: '', location: '' }); onDone(u); }
  };
  return (
    <form className="card cam-edit" onSubmit={save} aria-labelledby="add-h">
      <h2 id="add-h" className="field-wide">Add a camera by URL</h2>
      <label className="field"><span>Name</span>
        <input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required placeholder="Front gate" /></label>
      <label className="field"><span>Location</span>
        <input value={f.location} onChange={e => setF({ ...f, location: e.target.value })} placeholder="Optional" /></label>
      <label className="field field-wide"><span>Stream URL</span>
        <input value={f.rtsp_url} onChange={e => setF({ ...f, rtsp_url: e.target.value })} required
               placeholder="rtsp://user:pass@192.168.1.20:554/stream1" /></label>
      <div className="btn-row"><button type="submit" className="btn btn-primary"><Plus size={16} /> Add camera</button></div>
    </form>
  );
}

/** Hourly detections as a line; real buckets from /stats/series, oldest first. */
function HourLine({ series, label }) {
  if (!series) return <div className="hour-line hour-line-empty small muted">Loading…</div>;
  const vals = series.map(p => p.detections);
  const max = Math.max(1, ...vals);
  const W = 400, H = 80;
  const pts = vals.map((v, i) => [(i * W / Math.max(1, vals.length - 1)).toFixed(1), (H - 4 - v / max * (H - 10)).toFixed(1)]);
  const line = pts.map(p => p.join(',')).join(' ');
  return (
    <svg className="hour-line" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <path d={`M0,${H} ${pts.map(p => `L${p.join(',')}`).join(' ')} L${W},${H} Z`} fill="var(--accent-soft)" />
      <polyline points={line} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A registered camera, with the same expandable preview as the catalog. */
function YourRow({ c, now, run, busy, open, onToggle, editing, onEdit, onToggleMonitor, onRemove, onEdited }) {
  const h = health(c, now);
  const name = camTitle(c);
  const panelId = `mine-panel-${c.id}`;
  const [series, setSeries] = useState(null);
  const [check, setCheck] = useState(checks.get(`cam:${c.id}`));
  const [frameBroken, setFrameBroken] = useState(false);

  useEffect(() => {
    if (!open) return;
    let gone = false;
    run(() => api(`/stats/series?hours=24&bucket_min=60&camera_id=${c.id}`)).then(s => { if (!gone && s) setSeries(s); });
    return () => { gone = true; };
  }, [open, c.id, run]);
  useEffect(() => setFrameBroken(false), [c.latest_frame_url]);

  const refreshCheck = async () => {
    setCheck({ state: 'checking' });
    let next;
    try { next = { state: 'done', probe: await api(`/cameras/${c.id}/probe?refresh=true`) }; }
    catch (e) { next = { state: 'failed', error: e.message || 'request failed' }; }
    checks.set(`cam:${c.id}`, next);
    setCheck(next);
  };

  const total = series ? series.reduce((a, p) => a + p.detections, 0) : c.detection_count_24h;
  const peak = series && series.some(p => p.detections)
    ? series.reduce((a, p) => (p.detections > a.detections ? p : a), series[0]) : null;
  const v = view(check);
  const showFrame = c.latest_frame_url && !frameBroken;

  return (
    <li className={`cam-trow${open ? ' open' : ''}`}>
      <div className="cam-trow-main">
        <button type="button" className="crow-toggle mine-toggle" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
          <span className="chev" aria-hidden="true"><ChevronDown size={16} /></span>
          <span className="cam-trow-text">
            <strong>{name}</strong>
            <span className={`small tone-${h.tone}`}>
              <span className={`dot dot-${h.tone}`} aria-hidden="true" /> {h.label}
              {c.status === 'error' && c.last_error ? <span className="muted"> · {c.last_error}</span> : null}
            </span>
            <code className="url">{c.rtsp_url}</code>
          </span>
        </button>
        <div className="cam-trow-stats muted small">
          <span>{num(c.detection_count_24h)} detections / 24 h</span>
          <span>last frame {ago(c.last_seen_at, now)}</span>
        </div>
        <div className="cam-trow-actions">
          <label className="switch">
            <input type="checkbox" checked={c.is_active} disabled={busy} onChange={onToggleMonitor} />
            <span>Monitor</span>
          </label>
          <button className="icon-btn" aria-label={`Edit ${name}`} onClick={onEdit}><Pencil size={16} /></button>
          <button className="icon-btn icon-danger" aria-label={`Delete ${name}`} disabled={busy} onClick={onRemove}><Trash2 size={16} /></button>
        </div>
      </div>
      {editing && <EditRow c={c} run={run} onDone={onEdited} />}
      {open && (
        <div id={panelId} className="crow-panel mine-panel" role="region" aria-label={`Preview of ${name}`}>
          <div className="still-col">
            <div className="still">
              {showFrame ? (
                <>
                  <img src={c.latest_frame_url} alt={`Last analyzed frame from ${name}`} onError={() => setFrameBroken(true)} />
                  {c.latest_vehicle_count != null && <span className="still-chip still-chip-top">{c.latest_vehicle_count} vehicles</span>}
                  <span className="still-chip"><span className={`dot dot-${h.tone}`} aria-hidden="true" />Analyzed {ago(c.last_seen_at, now)}</span>
                </>
              ) : (
                <div className="still-msg" role="img" aria-label={`No recent frame from ${name}`}>
                  <CameraOff size={24} aria-hidden="true" />
                  <span>{c.last_seen_at ? `No frame image since ${ago(c.last_seen_at, now)}` : 'No frame analyzed yet'}</span>
                </div>
              )}
            </div>
            <span className="small muted">Last analyzed frame · {ago(c.last_seen_at, now)}</span>
          </div>
          <div className="crow-info">
            <span className="kicker">Detections · last 24 h</span>
            <span className="big-num">{num(total)}</span>
            <HourLine series={series} label={`Hourly detections for ${name}, ${num(total)} in 24 hours`} />
            {series && series.length > 1 && (
              <div className="axis"><span>{clock(series[0].t)}</span><span>now</span></div>
            )}
            <dl className="crow-dl">
              <div><dt>Peak hour</dt><dd>{peak ? `${clock(peak.t)} · ${num(peak.detections)}` : '—'}</dd></div>
              <div><dt>Open alerts</dt><dd>{num(c.open_alerts)}</dd></div>
              <div><dt>Added</dt><dd>{ago(c.created_at, now)}</dd></div>
            </dl>
          </div>
          <div className="crow-info">
            <span className="kicker">Stream check</span>
            <div role="status" aria-live="polite" className="verdict">
              <StatusLabel k={v.key} pill />
              <span className="verdict-why">{check ? v.reason : 'Check whether the stream answers right now.'}</span>
            </div>
            {v.checkedAt && (
              <dl className="crow-dl crow-dl-2">
                <div><dt>Response time</dt><dd className={v.streamError ? 'tone-bad' : undefined}>
                  {v.latencyMs != null ? fmtMs(v.latencyMs) : v.streamError ? `Failed · ${v.streamError}` : '—'}</dd></div>
                <div><dt>Stream type</dt><dd>{v.kind}</dd></div>
              </dl>
            )}
            <div className="btn-row">
              <button type="button" className="btn btn-sm" onClick={refreshCheck} disabled={v.key === 'checking'}>
                <RefreshCw size={14} aria-hidden="true" className={v.key === 'checking' ? 'spin' : undefined} />
                {v.key === 'checking' ? 'Checking…' : 'Refresh check'}
              </button>
            </div>
          </div>
        </div>
      )}
    </li>
  );
}

/** Verdict counts and stream response times across the catalog — all from this session's probes. */
function CatalogHealth({ counts, total, latencies }) {
  const checked = counts.live + counts.stale + counts.offline;
  const rest = total - checked;
  const { median, p90 } = quantiles(latencies);
  const hist = histogram(latencies);
  const top = Math.max(1, ...hist.map(b => b.n));
  const legend = [['Live', counts.live, 'live'], ['Stale', counts.stale, 'stale'], ['Offline', counts.offline, 'offline'], ['Not checked', rest, 'idle']];
  return (
    <div className="cat-health">
      <div className="cat-health-cell">
        <span className="kicker">Catalog health</span>
        <div className="ring-row">
          <div className="ring" role="img"
               aria-label={`${counts.live} live, ${counts.stale} stale, ${counts.offline} offline, ${rest} not checked`}
               style={{ background: ring(legend.map(([, n, k]) => [n, TONE_COLOR[k]])) }}>
            <div className="ring-hole"><strong>{checked}</strong><span>checked</span></div>
          </div>
          <ul className="legend">
            {legend.map(([label, n, k]) => (
              <li key={label}><span className="dot" style={{ background: TONE_COLOR[k] }} aria-hidden="true" />{label}<strong>{n}</strong></li>
            ))}
          </ul>
        </div>
      </div>
      <div className="cat-health-cell">
        <span className="kicker">Stream response</span>
        {latencies.length ? (
          <>
            <div className="resp-head"><span className="big-num">{fmtMs(median)}</span><span className="muted small">median</span>
              <span className="small resp-p90">p90 {fmtMs(p90)}</span></div>
            <div className="hist" aria-hidden="true">
              {hist.map((b, i) => <div key={b.label} title={`${b.n} cameras`} className={i === BINS.length - 1 ? 'slow' : undefined}
                                       style={{ height: `${4 + b.n / top * 40}px` }} />)}
            </div>
            <div className="hist-axis" aria-hidden="true">{hist.map(b => <span key={b.label}>{b.label}</span>)}</div>
            <p className="sr">{hist.map(b => `${b.n} cameras ${b.label}`).join(', ')}</p>
          </>
        ) : <p className="small muted">Response times appear once a stream answers a check.</p>}
      </div>
    </div>
  );
}

export default function Cameras({ cameras, now, run, refresh, notify }) {
  const [catalog, setCatalog] = useState(null);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(null);
  const [route, setRoute] = useState('');
  const [status, setStatus] = useState('all');
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState(() => new Set());
  const [mineOpen, setMineOpen] = useState(() => new Set());
  const [, setTick] = useState(0); // re-render when a probe lands in the shared map
  const [progress, setProgress] = useState(null); // { done, total } while Check all runs
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    fetch('/fresno-cameras.json').then(r => r.json()).then(setCatalog).catch(() => setCatalog([]));
    return () => { alive.current = false; };
  }, []);

  const registered = useMemo(() => new Set(cameras.map(c => c.rtsp_url)), [cameras]);
  const routes = useMemo(() => [...new Set((catalog || []).map(c => c.route))].sort(), [catalog]);

  const keyOf = (cam) => view(checks.get(cam.slug)).key;

  const probeOne = useCallback(async (cam) => {
    checks.set(cam.slug, { state: 'checking' });
    if (alive.current) setTick(t => t + 1);
    let next;
    try {
      next = { state: 'done', probe: await api('/cameras/probe', { method: 'POST', body: { stream_url: cam.stream_url, thumb_url: cam.thumb_url, refresh: true } }) };
    } catch (e) {
      next = { state: 'failed', error: e.message || 'request failed' };
    }
    checks.set(cam.slug, next);
    if (alive.current) setTick(t => t + 1);
    return next;
  }, []);

  const checkAll = async () => {
    if (progress || !catalog) return;
    const list = [...catalog];
    let done = 0, next = 0, failed = 0, firstError = '';
    setProgress({ done, total: list.length });
    const worker = async () => {
      while (next < list.length && alive.current) {
        const r = await probeOne(list[next++]);
        if (r.state === 'failed') { failed++; firstError = firstError || r.error; }
        done++;
        if (alive.current) setProgress({ done, total: list.length });
      }
    };
    await Promise.all(Array.from({ length: CHECK_ALL_PARALLEL }, worker));
    lastFullCheck = new Date().toISOString();
    if (!alive.current) return;
    setProgress(null);
    if (failed) notify(`${failed} of ${list.length} checks couldn’t run: ${firstError}`);
  };

  const toggleSet = (setter, id) => setter(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const toggleMonitor = async (c) => {
    setBusy(c.id);
    await run(() => api(`/cameras/${c.id}`, { method: 'PATCH', body: { is_active: !c.is_active } }));
    setBusy(null); refresh();
  };

  const remove = async (c) => {
    if (!window.confirm(`Delete “${camTitle(c)}” and all of its detections and alerts? This can’t be undone.`)) return;
    setBusy(c.id);
    const ok = await run(() => api(`/cameras/${c.id}`, { method: 'DELETE' }).then(() => true));
    setBusy(null);
    if (ok) { notify('Camera deleted.'); refresh(); }
  };

  const addFromCatalog = async (cam) => {
    setBusy(cam.slug);
    const u = await run(() => api('/cameras', { method: 'POST', body: {
      name: cam.name, rtsp_url: cam.stream_url, location: cam.location,
      description: `Caltrans ${cam.route} · ${cam.location}`,
    } }));
    setBusy(null);
    if (u) { notify(`${camTitle(u)} added. First frame within one analysis cycle.`); refresh(); }
  };

  const all = catalog || [];
  const byRoute = all.filter(c => !route || c.route === route);
  const filtered = byRoute.filter(c => status === 'all' || keyOf(c) === status);
  const shown = showAll ? filtered : filtered.slice(0, PAGE);
  const counts = { live: 0, stale: 0, offline: 0 };
  const latencies = [];
  all.forEach(c => {
    const v = view(checks.get(c.slug));
    if (v.key in counts) counts[v.key]++;
    if (v.latencyMs != null) latencies.push(v.latencyMs);
  });
  const routeLabel = route || 'any route';
  const monitoring = cameras.filter(c => c.is_active).length;

  return (
    <div className="stack">
      <div className="hello">
        <div>
          <p className="eyebrow">Cameras</p>
          <h1>{cameras.length} camera{cameras.length === 1 ? '' : 's'} connected</h1>
          {catalog && catalog.length > 0 && <p className="muted small">{catalog.length} available from Caltrans, Fresno County</p>}
        </div>
      </div>

      <section className="card" aria-labelledby="mine-h">
        <div className="card-head">
          <h2 id="mine-h">Your cameras</h2>
          {cameras.length > 0 && <span className="muted small card-head-end">Monitoring {monitoring} of {cameras.length}</span>}
        </div>
        {!cameras.length && <p className="empty">None yet. Add one from the Caltrans list below or by URL.</p>}
        <ul className="cam-table">
          {cameras.map(c => (
            <YourRow key={c.id} c={c} now={now} run={run} busy={busy === c.id}
                     open={mineOpen.has(c.id)} onToggle={() => toggleSet(setMineOpen, c.id)}
                     editing={editing === c.id} onEdit={() => setEditing(editing === c.id ? null : c.id)}
                     onToggleMonitor={() => toggleMonitor(c)} onRemove={() => remove(c)}
                     onEdited={(saved) => { setEditing(null); if (saved) { notify('Camera updated.'); refresh(); } }} />
          ))}
        </ul>
      </section>

      <AddCustom run={run} onDone={(u) => { notify(`${camTitle(u)} added.`); refresh(); }} />

      <section className="card" aria-labelledby="cat-h">
        <div className="card-head cat-head">
          <div>
            <h2 id="cat-h">Caltrans cameras, Fresno County</h2>
            <p className="muted small">{all.length} cameras · stills refresh every 1–2 min</p>
          </div>
          <div className="cat-run">
            {progress ? (
              <div role="status" aria-live="polite" className="run-progress">
                <div className="bar"><div style={{ width: `${Math.round(progress.done / progress.total * 100)}%` }} /></div>
                <span className="small">Checking {Math.min(progress.done + 1, progress.total)} of {progress.total}…</span>
              </div>
            ) : (
              <>
                <span className="small muted">{lastFullCheck ? `Last full check ${ago(lastFullCheck, now)}` : 'Not checked yet'}</span>
                <button type="button" className="btn btn-sm" onClick={checkAll} disabled={!all.length}>
                  <RefreshCw size={14} aria-hidden="true" />Check all</button>
              </>
            )}
          </div>
        </div>

        {all.length > 0 && <CatalogHealth counts={counts} total={all.length} latencies={latencies} />}

        {all.length > 0 && (
          <div className="filters cat-filters">
            <label className="select cat-route"><span>Route</span>
              <select value={route} onChange={e => { setRoute(e.target.value); setShowAll(false); }}>
                <option value="">All routes</option>
                {routes.map(r => <option key={r}>{r}</option>)}
              </select>
            </label>
            <div className="seg" role="group" aria-label="Filter by status">
              {[['all', 'All'], ['live', 'Live'], ['stale', 'Stale'], ['offline', 'Offline']].map(([k, label]) => (
                <button key={k} type="button" className={status === k ? 'on' : undefined} aria-pressed={status === k}
                        onClick={() => { setStatus(k); setShowAll(false); }}>
                  {k !== 'all' && <span className="dot" style={{ background: TONE_COLOR[k] }} aria-hidden="true" />}
                  {label} <span className="seg-n">{k === 'all' ? byRoute.length : byRoute.filter(c => keyOf(c) === k).length}</span>
                </button>
              ))}
            </div>
            <span className="small muted cat-showing">Showing {shown.length} of {filtered.length}</span>
          </div>
        )}

        {catalog === null ? <p className="empty">Loading the catalog…</p>
          : !all.length ? <p className="empty">Catalog unavailable.</p>
          : !filtered.length ? (
            <div className="cat-empty">
              <span className="cat-empty-icon"><CameraOff size={20} aria-hidden="true" /></span>
              <strong>No {status === 'all' ? '' : `${status} `}cameras on {routeLabel}</strong>
              <span className="small muted">Try another route or status, or run Check all to refresh verdicts.</span>
              <button type="button" className="btn btn-sm" onClick={() => { setRoute(''); setStatus('all'); }}>Clear filters</button>
            </div>
          ) : (
            <ul className="catalog-list" aria-label="Caltrans cameras">
              {shown.map(cam => (
                <CameraRow key={cam.slug} cam={cam} added={registered.has(cam.stream_url)} check={checks.get(cam.slug)}
                           open={open.has(cam.slug)} onToggle={() => toggleSet(setOpen, cam.slug)}
                           onRefresh={() => probeOne(cam)} onAdd={() => addFromCatalog(cam)}
                           busy={busy === cam.slug} now={now} />
              ))}
            </ul>
          )}

        {filtered.length > PAGE && (
          <div className="cat-more">
            <span className="small muted">{showAll ? `Showing all ${filtered.length}` : `${filtered.length - shown.length} more cameras`}</span>
            <button type="button" className="btn btn-sm" onClick={() => setShowAll(s => !s)}>
              {showAll ? 'Show fewer' : `Show all ${filtered.length}`}</button>
          </div>
        )}
      </section>
    </div>
  );
}
