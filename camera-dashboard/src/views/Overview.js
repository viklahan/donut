import React, { useEffect, useMemo, useState } from 'react';
import { VideoOff } from 'lucide-react';
import { api } from '../api';
import { ago, camSubtitle, camTitle, flow, health, mixFromReasoning, num } from '../util';
import TrafficChart from '../components/TrafficChart';
import ReviewCard from '../components/ReviewCard';
import LiveView from '../components/LiveView';

function busiestHour(series) {
  const pts = (series || []).filter(p => p.avg_vehicles != null);
  if (!pts.length) return null;
  const best = pts.reduce((a, b) => (b.avg_vehicles > a.avg_vehicles ? b : a));
  const peak = Math.max(...pts.map(p => p.max_vehicles ?? 0));
  return { label: new Date(best.t).toLocaleTimeString([], { hour: 'numeric' }), peak };
}

function headline(cams, settings) {
  const watched = cams.filter(c => c.is_active);
  if (!cams.length) return 'Add your first camera to get started.';
  if (!watched.length) return 'No cameras are being monitored.';
  const live = watched.filter(c => c.status === 'online');
  const worst = live.reduce((m, c) => Math.max(m, c.latest_vehicle_count ?? 0), 0);
  const f = flow(live.length ? worst : null, settings).key;
  const traffic = { jam: 'There’s a traffic jam.', heavy: 'Traffic is heavy.', normal: 'Traffic is light.', none: '' }[f];
  return `${live.length} of ${watched.length} cameras live. ${traffic}`.trim();
}

export default function Overview({ cameras, stats, settings, now, run, triggerNow, reviewTotal, refresh }) {
  const [selId, setSelId] = useState(null);
  const [allSeries, setAllSeries] = useState(null);
  const [camSeries, setCamSeries] = useState(null);
  const [latest, setLatest] = useState(null);
  const [queue, setQueue] = useState([]);

  const ordered = useMemo(() => {
    const rank = { online: 0, offline: 1, error: 2, inactive: 3 };
    return [...cameras].sort((a, b) => rank[a.status] - rank[b.status] || camTitle(a).localeCompare(camTitle(b)));
  }, [cameras]);
  const sel = cameras.find(c => c.id === selId) || ordered[0];

  // whole-site series for the "busiest hour" KPI
  useEffect(() => {
    run(() => api('/stats/series?hours=24&bucket_min=60')).then(s => s && setAllSeries(s));
  }, [run, stats]);

  useEffect(() => {
    if (!sel) return;
    run(() => api(`/stats/series?hours=24&bucket_min=60&camera_id=${sel.id}`)).then(s => s && setCamSeries(s));
    run(() => api(`/detections?camera_id=${sel.id}&limit=1`)).then(p => p && setLatest(p.detections[0] || null));
  }, [run, sel?.id, sel?.last_seen_at]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    run(() => api('/detections?flagged=true&reviewed=false&hours=24&limit=3')).then(p => p && setQueue(p.detections));
  }, [run, reviewTotal]);

  const bh = busiestHour(allSeries);
  const camPeak = camSeries ? Math.max(0, ...camSeries.map(p => p.max_vehicles ?? 0)) : null;
  const live = cameras.filter(c => c.status === 'online').length;
  const accuracy = stats?.reviewed ? Math.round((100 * stats.confirmed) / stats.reviewed) : null;
  const today = new Date(now).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  const selFlow = flow(sel?.status === 'online' ? sel.latest_vehicle_count : null, settings);
  const latestForSel = latest && latest.camera_id === sel?.id ? latest : null;
  const mix = mixFromReasoning(latestForSel?.reasoning);

  return (
    <div className="stack">
      <div className="hello">
        <div>
          <p className="eyebrow">{today}</p>
          <h1>{headline(cameras, settings)}</h1>
        </div>
        <div className="hello-actions">
          <a className="btn" href="#/cameras">Add camera</a>
          <button className="btn btn-primary" onClick={triggerNow} disabled={settings?.paused}>Analyze now</button>
        </div>
      </div>

      <section aria-label="Today at a glance" className="kpis">
        <div className="card kpi">
          <span className="kpi-label">Detections today</span>
          <span className="kpi-value">{num(stats?.detections)}</span>
          <span className="kpi-sub">across {live} live camera{live === 1 ? '' : 's'}</span>
        </div>
        <div className="card kpi">
          <span className="kpi-label">Busiest hour</span>
          <span className="kpi-value">{bh?.label ?? '—'}</span>
          <span className="kpi-sub">{bh ? `peak ${bh.peak} vehicles in frame` : 'not enough data yet'}</span>
        </div>
        <a className="card kpi kpi-link" href="#/alerts">
          <span className="kpi-label">Open alerts</span>
          <span className={`kpi-value ${stats?.open_alerts ? 'tone-bad' : ''}`}>{num(stats?.open_alerts)}</span>
          <span className="kpi-sub">{stats ? `${stats.critical_alerts} red in the last 24 h` : ''}</span>
        </a>
        <a className="card kpi kpi-link" href="#/review">
          <span className="kpi-label">Model accuracy (reviewed)</span>
          <span className="kpi-value">{accuracy == null ? '—' : `${accuracy}%`}</span>
          <span className="kpi-sub">{accuracy == null ? 'appears once you review detections'
            : `${stats.confirmed} of ${stats.reviewed} checked were right`}</span>
        </a>
      </section>

      <div className="split">
        <section className="card cam-list" aria-labelledby="cams-h">
          <div className="cam-list-head">
            <h2 id="cams-h">Cameras</h2>
            <span className="muted">{cameras.length}</span>
          </div>
          {!cameras.length && <p className="empty">No cameras yet. <a href="#/cameras">Add one</a>.</p>}
          <ul>
            {ordered.map(c => {
              const h = health(c, now);
              const on = c.id === sel?.id;
              return (
                <li key={c.id}>
                  <button className={`cam-row ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => setSelId(c.id)}>
                    {c.latest_frame_url && c.status !== 'error'
                      ? <img src={c.latest_frame_url} alt="" className="cam-thumb" />
                      : <span className="cam-thumb cam-thumb-off" aria-hidden="true"><VideoOff size={18} /></span>}
                    <span className="cam-row-text">
                      <span className="cam-row-name">{camTitle(c)}</span>
                      <span className={`cam-row-status tone-${h.tone}`}>{h.label}</span>
                    </span>
                    <span className="cam-row-count" title="Vehicles in the latest frame">
                      {c.status === 'online' ? c.latest_vehicle_count ?? '—' : '—'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <div className="stack split-main">
          {sel && (
            <section className="card hero" aria-labelledby="sel-h">
              <div className="hero-head">
                <div>
                  <h2 id="sel-h">{camTitle(sel)}</h2>
                  <p className="muted">
                    {camSubtitle(sel)}{sel.last_seen_at ? ` · last frame ${ago(sel.last_seen_at, now)}` : ''}
                  </p>
                </div>
                {sel.status === 'online'
                  ? <span className={`pill pill-${selFlow.key}`}><span className="dot" />{selFlow.label}</span>
                  : <span className={`pill pill-${health(sel, now).tone}`}><span className="dot" />{health(sel, now).label}</span>}
              </div>
              <div className="hero-body">
                {/^rtsps?:/i.test(sel.rtsp_url || '')
                  ? <div className="hero-img hero-live">
                      <LiveView key={sel.id} cameraId={sel.id} title={camTitle(sel)} />
                      {sel.latest_frame_url && (
                        <a className="hero-analyzed" href={sel.latest_frame_url} target="_blank" rel="noreferrer">
                          <img src={sel.latest_frame_url} alt="" />
                          <span>Last analyzed frame{sel.last_seen_at ? ` · ${ago(sel.last_seen_at, now)}` : ''}</span>
                        </a>)}
                    </div>
                  : sel.latest_frame_url
                  ? <a href={sel.latest_frame_url} target="_blank" rel="noreferrer" className="hero-img">
                      <img src={sel.latest_frame_url} alt={`Latest annotated frame from ${camTitle(sel)}`} />
                    </a>
                  : <div className="hero-img hero-img-off">
                      <VideoOff size={28} aria-hidden="true" />
                      <span>{sel.status === 'error' ? sel.last_error : 'No frame yet'}</span>
                      <a href="#/cameras">Check the stream settings</a>
                    </div>}
                <dl className="hero-stats">
                  <div><dt>In frame now</dt><dd>{sel.status === 'online' ? sel.latest_vehicle_count ?? '—' : '—'}</dd></div>
                  <div><dt>24 h peak</dt><dd>{camPeak || '—'}</dd></div>
                  <div><dt>Detections 24 h</dt><dd>{num(sel.detection_count_24h)}</dd></div>
                  <div><dt>Open alerts</dt><dd className={sel.open_alerts ? 'tone-bad' : ''}>{num(sel.open_alerts)}</dd></div>
                  <div className="span-2">
                    <dt>Mix in the latest frame</dt>
                    <dd className="chips">
                      {mix.length ? mix.map(m => <span key={m.label} className="chip">{m.n} {m.label}</span>)
                        : <span className="muted">—</span>}
                    </dd>
                  </div>
                </dl>
              </div>
            </section>
          )}

          <TrafficChart cameraId={sel?.id} heavy={settings?.heavy_traffic_min} run={run} />

          <section aria-labelledby="rv-h" className="stack-sm">
            <div className="section-head">
              <h2 id="rv-h">Needs your review</h2>
              <span className="muted">Each answer becomes training data for this site’s next model.</span>
              {reviewTotal > 0 && <a href="#/review" className="see-all">See all {num(reviewTotal)}</a>}
            </div>
            {queue.length ? (
              <div className="review-grid">
                {queue.map(d => (
                  <ReviewCard key={d.id} d={d} run={run} cameraName={camTitle(cameras.find(c => c.id === d.camera_id) || { name: d.camera_name })}
                              onChange={u => { setQueue(q => q.map(x => (x.id === u.id ? u : x))); refresh(); }} />
                ))}
              </div>
            ) : (
              <p className="card empty">Nothing to review from the last 24 hours.</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
