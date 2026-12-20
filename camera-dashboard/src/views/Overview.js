import React, { useEffect, useMemo, useState } from 'react';
import { VideoOff } from 'lucide-react';
import { api } from '../api';
import { ago, camSubtitle, camTitle, flow, health, mixFromReasoning, num } from '../util';
import { view } from '../liveness';
import TrafficChart from '../components/TrafficChart';
import ReviewCard from '../components/ReviewCard';
import LiveView from '../components/LiveView';
import HlsPlayer from '../components/HlsPlayer';
import { HlsPanel, SignalPanel } from '../components/Telemetry';

/** [['red car', 2], ['laptop', 1]] from live boxes, most common first. */
export function countLabels(boxes) {
  const m = new Map();
  boxes.forEach(([label]) => m.set(label, (m.get(label) || 0) + 1));
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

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
  const traffic = { jam: 'Traffic jam detected.', heavy: 'Traffic is heavy.', normal: 'Traffic is flowing normally.', none: '' }[f];
  return `${live.length} of ${watched.length} cameras live. ${traffic}`.trim();
}

/** How a camera's stream can be watched: rtsp plays live over WebRTC; HLS is delayed by its segments. */
export const sourceKind = (cam) => {
  const u = cam?.rtsp_url || '';
  if (/^rtsps?:/i.test(u)) return 'rtsp';
  if (/\.m3u8(\?|$)/i.test(u)) return 'hls';
  return 'other';
};

/** Live cameras first, then RTSP before HLS (they're the ones that play live), then by name. */
function order(cameras) {
  const rank = { online: 0, offline: 1, error: 2, inactive: 3 };
  const src = { rtsp: 0, hls: 1, other: 2 };
  return [...cameras].sort((a, b) => rank[a.status] - rank[b.status]
    || src[sourceKind(a)] - src[sourceKind(b)] || camTitle(a).localeCompare(camTitle(b)));
}

/** The analyzer's latest result for one camera, polled every second while it's on screen. */
export const FRESH_MS = 5000;
function useScene(cameraId, enabled) {
  const [scene, setScene] = useState(null);
  useEffect(() => {
    setScene(null);
    if (!cameraId || !enabled) return undefined;
    let gone = false;
    const pull = () => api(`/cameras/${cameraId}/now`)
      .then(d => { if (!gone) setScene(d); })
      .catch(() => { if (!gone) setScene(null); });
    pull();
    const t = setInterval(pull, 1000);
    return () => { gone = true; clearInterval(t); };
  }, [cameraId, enabled]);
  return scene;
}

export default function Overview({ cameras, stats, settings, now, run, reviewTotal, refresh }) {
  const [selId, setSelId] = useState(null);
  const [allSeries, setAllSeries] = useState(null);
  const [camSeries, setCamSeries] = useState(null);
  const [latest, setLatest] = useState(null);
  const [queue, setQueue] = useState([]);
  const [signal, setSignal] = useState(null);
  const [hlsSignal, setHlsSignal] = useState(null);
  const [hls, setHls] = useState(null);
  const [stageMode, setStageMode] = useState('video'); // video | still

  const ordered = useMemo(() => order(cameras), [cameras]);
  const sel = cameras.find(c => c.id === selId) || ordered[0];
  const kind = sourceKind(sel);
  const scene = useScene(sel?.id, kind === 'rtsp');
  const sceneLive = scene && scene.age_ms < FRESH_MS ? scene : null;

  useEffect(() => {
    run(() => api('/stats/series?hours=24&bucket_min=60')).then(s => s && setAllSeries(s));
  }, [run, stats]);

  useEffect(() => {
    if (!sel) return;
    run(() => api(`/stats/series?hours=24&bucket_min=60&camera_id=${sel.id}`)).then(s => s && setCamSeries(s));
    run(() => api(`/detections?camera_id=${sel.id}&limit=1`)).then(p => p && setLatest(p.detections[0] || null));
  }, [run, sel?.id, sel?.last_seen_at]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!sel || kind !== 'hls') return undefined;
    let gone = false;
    api(`/cameras/${sel.id}/probe`)
      .then(p => { if (!gone) setHls({ id: sel.id, delay: view({ state: 'done', probe: p }).delay }); })
      .catch(() => {});
    return () => { gone = true; };
  }, [sel?.id, kind]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    run(() => api('/detections?flagged=true&reviewed=false&hours=24&limit=3')).then(p => p && setQueue(p.detections));
  }, [run, reviewTotal]);

  const bh = busiestHour(allSeries);
  const peaks = (camSeries || []).map(p => p.max_vehicles).filter(v => v != null);
  const camPeak = peaks.length ? Math.max(...peaks) : null;
  const live = cameras.filter(c => c.status === 'online').length;
  const accuracy = stats?.reviewed ? Math.round((100 * stats.confirmed) / stats.reviewed) : null;
  const today = new Date(now).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  const selFlow = flow(sel?.status === 'online' ? sel.latest_vehicle_count : null, settings);
  const latestForSel = latest && latest.camera_id === sel?.id ? latest : null;
  const mix = mixFromReasoning(latestForSel?.reasoning);
  const selHealth = health(sel, now);

  return (
    <div className="stack">
      <div className="hello">
        <div>
          <span className="hello-date">{today}</span>
          <h1>{headline(cameras, settings)}</h1>
        </div>
        <div className="hello-actions">
          <a className="btn" href="#/cameras">Manage cameras</a>
        </div>
      </div>

      <section aria-label="Today at a glance" className="kpis">
        <div className="kpi">
          <span className="kpi-label">Detections today</span>
          <span className="kpi-value">{num(stats?.detections)}</span>
          <span className="kpi-sub">across {live} live camera{live === 1 ? '' : 's'}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Busiest hour</span>
          <span className="kpi-value">{bh?.label ?? '—'}</span>
          <span className="kpi-sub">{bh ? `peak ${bh.peak} vehicles in frame` : 'not enough data yet'}</span>
        </div>
        <a className="kpi kpi-link" href="#/alerts">
          <span className="kpi-label">Open alerts</span>
          <span className={`kpi-value ${stats?.open_alerts ? 'tone-bad' : ''}`}>{num(stats?.open_alerts)}</span>
          <span className="kpi-sub">{stats ? `${stats.critical_alerts} red in the last 24 h` : ''}</span>
        </a>
        <a className="kpi kpi-link" href="#/review">
          <span className="kpi-label">Model accuracy (reviewed)</span>
          <span className="kpi-value">{accuracy == null ? '—' : `${accuracy}%`}</span>
          <span className="kpi-sub">{accuracy == null ? 'appears once you review detections'
            : `${stats.confirmed} of ${stats.reviewed} checked were right`}</span>
        </a>
      </section>

      {!cameras.length && <p className="card empty">No cameras yet. <a href="#/cameras">Add one</a>.</p>}

      {sel && (
        <section className="card stage" aria-labelledby="sel-h">
          <div className="stage-head">
            <div>
              <h2 id="sel-h">{camTitle(sel)}</h2>
              <div className="meta-inline">
                {camSubtitle(sel) && <span>{camSubtitle(sel)}</span>}
                {sceneLive ? (
                  <span>Analyzing live, {(sceneLive.age_ms / 1000).toFixed(1)} s ago</span>
                ) : sel.last_seen_at ? (
                  <span>Analyzed {ago(sel.last_seen_at, now)}</span>
                ) : null}
              </div>
            </div>
            <div className="stage-head-right">
              {kind === 'hls' && (
                <div className="seg" role="group" aria-label="Stage view">
                  <button
                    type="button"
                    className={stageMode === 'video' ? 'on' : ''}
                    aria-pressed={stageMode === 'video'}
                    onClick={() => setStageMode('video')}
                  >
                    Live video
                  </button>
                  <button
                    type="button"
                    className={stageMode === 'still' ? 'on' : ''}
                    aria-pressed={stageMode === 'still'}
                    onClick={() => setStageMode('still')}
                  >
                    Analyzed frame
                  </button>
                </div>
              )}
              {sel.status === 'online'
                ? <span className={`state-text state-${selFlow.key}`}>{selFlow.label}</span>
                : <span className={`state-text state-${selHealth.tone}`}>{selHealth.label}</span>}
            </div>
          </div>

          <div className="stage-body">
            <div className="stage-video">
              {kind === 'rtsp'
                ? <LiveView key={sel.id} cameraId={sel.id} title={camTitle(sel)} onSignal={setSignal} scene={sceneLive} />
                : kind === 'hls' && stageMode === 'video'
                ? <HlsPlayer
                    key={sel.id}
                    cameraId={sel.id}
                    streamUrl={sel.rtsp_url}
                    posterUrl={sel.latest_frame_url}
                    title={camTitle(sel)}
                    onSignal={setHlsSignal}
                  />
                : sel.latest_frame_url
                ? <a href={sel.latest_frame_url} target="_blank" rel="noreferrer" className="stage-still">
                    <img
                      src={`${sel.latest_frame_url}${sel.latest_frame_url.includes('?') ? '&' : '?'}t=${Math.floor(now / 15000)}`}
                      alt={`Latest analyzed frame from ${camTitle(sel)}`}
                      referrerPolicy="no-referrer"
                    />
                    <span className="still-caption">Analyzed {ago(sel.last_seen_at, now)}</span>
                  </a>
                : <div className="stage-off">
                    <VideoOff size={28} aria-hidden="true" />
                    <span>{sel.status === 'error' ? sel.last_error : 'No frame yet'}</span>
                    <a href="#/cameras">Check stream settings</a>
                  </div>}
            </div>

            <aside className="stage-side">
              {kind === 'rtsp' && <SignalPanel signal={signal} />}
              {kind === 'hls' && <HlsPanel delay={hls?.id === sel.id ? hls.delay : null} signal={stageMode === 'video' ? hlsSignal : null} />}

              <section className="tele" aria-labelledby="scene-h">
                <div className="tele-head">
                  <h3 id="scene-h">Scene</h3>
                  <span className={`tele-state ${sceneLive ? 'tele-live' : ''}`}>
                    {sceneLive ? `YOLO ${sceneLive.processing_time_ms} ms`
                      : `Every ${settings?.interval_sec ?? '—'} s`}
                  </span>
                </div>
                <dl className="tele-grid tele-grid-lg">
                  <div><dt>Vehicles in frame</dt><dd>{sceneLive ? sceneLive.vehicle_count
                    : sel.status === 'online' ? sel.latest_vehicle_count ?? '—' : '—'}</dd></div>
                  <div><dt>24 h peak</dt><dd>{camPeak ?? '—'}</dd></div>
                  <div><dt>Detections 24 h</dt><dd>{num(sel.detection_count_24h)}</dd></div>
                  <div><dt>Open alerts</dt><dd className={sel.open_alerts ? 'tone-bad' : ''}>{num(sel.open_alerts)}</dd></div>
                </dl>
                {sceneLive ? (
                  sceneLive.boxes.length > 0 && (
                    <div className="label-list">
                      {countLabels(sceneLive.boxes).map(([label, n]) =>
                        <span key={label} className="label-item">{n} {label}</span>)}
                    </div>
                  )
                ) : mix.length > 0 && (
                  <div className="label-list">
                    {mix.map(m => <span key={m.label} className="label-item">{m.n} {m.label}</span>)}
                  </div>
                )}
                {(kind === 'rtsp' || (kind === 'hls' && stageMode === 'video')) && sel.latest_frame_url && (
                  <a className="tele-frame" href={sel.latest_frame_url} target="_blank" rel="noreferrer">
                    <img
                      src={`${sel.latest_frame_url}${sel.latest_frame_url.includes('?') ? '&' : '?'}t=${Math.floor(now / 15000)}`}
                      alt=""
                      referrerPolicy="no-referrer"
                    />
                    <span>Last analyzed frame<br /><span className="muted">{ago(sel.last_seen_at, now)}</span></span>
                  </a>
                )}
              </section>
            </aside>
          </div>

          <nav className="strip" aria-label="Cameras">
            {ordered.map(c => {
              const h = health(c, now);
              const on = c.id === sel.id;
              const k = sourceKind(c);
              return (
                <button key={c.id} className={`strip-cam ${on ? 'on' : ''}`} aria-pressed={on}
                        onClick={() => { setSelId(c.id); setSignal(null); setHlsSignal(null); }}>
                  {c.latest_frame_url && c.status !== 'error'
                    ? <img src={c.latest_frame_url} alt="" referrerPolicy="no-referrer" />
                    : <span className="strip-off" aria-hidden="true"><VideoOff size={16} /></span>}
                  <span className="strip-text">
                    <span className="strip-name">{camTitle(c)}</span>
                    <span className={`strip-meta tone-${h.tone}`}>
                      <span>{h.label}</span>
                      <span className="strip-src">{k === 'rtsp' ? 'RTSP' : k === 'hls' ? 'HLS' : ''}</span>
                    </span>
                  </span>
                </button>
              );
            })}
          </nav>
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
  );
}
