import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, VideoOff } from 'lucide-react';
import { api } from '../api';
import {
  ago,
  camRoute,
  camSubtitle,
  camTitle,
  dayTime,
  flow,
  health,
  mixFromReasoning,
  num,
} from '../util';
import TrafficChart from '../components/TrafficChart';
import ReviewCard from '../components/ReviewCard';
import LiveView from '../components/LiveView';
import HlsPlayer from '../components/HlsPlayer';
import CorridorSchematic from '../components/CorridorSchematic';
import RouteShield from '../components/RouteShield';

/** [['red car', 2], ['laptop', 1]] from live boxes, most common first. */
export function countLabels(boxes) {
  const m = new Map();
  boxes.forEach(([label]) => m.set(label, (m.get(label) || 0) + 1));
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function busiestHour(series) {
  const pts = (series || []).filter((p) => p.avg_vehicles != null);
  if (!pts.length) return null;
  const best = pts.reduce((a, b) => (b.avg_vehicles > a.avg_vehicles ? b : a));
  const peak = Math.max(...pts.map((p) => p.max_vehicles ?? 0));
  return { label: new Date(best.t).toLocaleTimeString([], { hour: 'numeric' }), peak };
}

function headline(cams, settings) {
  const watched = cams.filter((c) => c.is_active);
  if (!cams.length) return 'Add your first highway camera to begin monitoring.';
  if (!watched.length) return 'All cameras are currently paused.';
  const live = watched.filter((c) => c.status === 'online');
  const worst = live.reduce((m, c) => Math.max(m, c.latest_vehicle_count ?? 0), 0);
  const f = flow(live.length ? worst : null, settings).key;
  const traffic = {
    jam: 'Congestion alert active.',
    heavy: 'Heavy corridor flow.',
    normal: 'Corridors flowing normally.',
    none: '',
  }[f];
  return `${live.length} of ${watched.length} corridors live. ${traffic}`.trim();
}

export const sourceKind = (cam) => {
  const u = cam?.rtsp_url || '';
  if (/^rtsps?:/i.test(u)) return 'rtsp';
  if (/\.m3u8(\?|$)/i.test(u)) return 'hls';
  return 'other';
};

function order(cameras) {
  const rank = { online: 0, offline: 1, error: 2, inactive: 3 };
  const src = { rtsp: 0, hls: 1, other: 2 };
  return [...cameras].sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      src[sourceKind(a)] - src[sourceKind(b)] ||
      camTitle(a).localeCompare(camTitle(b)),
  );
}

export const FRESH_MS = 5000;
function useScene(cameraId, enabled) {
  const [scene, setScene] = useState(null);
  useEffect(() => {
    setScene(null);
    if (!cameraId || !enabled) return undefined;
    let gone = false;
    const pull = () =>
      api(`/cameras/${cameraId}/now`)
        .then((d) => {
          if (!gone) setScene(d);
        })
        .catch(() => {
          if (!gone) setScene(null);
        });
    pull();
    const t = setInterval(pull, 1000);
    return () => {
      gone = true;
      clearInterval(t);
    };
  }, [cameraId, enabled]);
  return scene;
}

export default function Overview({
  cameras,
  stats,
  settings,
  now,
  run,
  notify,
  reviewTotal,
  refresh,
  routeFilter,
  setRouteFilter,
}) {
  const [selId, setSelId] = useState(null);
  const [allSeries, setAllSeries] = useState(null);
  const [camSeries, setCamSeries] = useState(null);
  const [latest, setLatest] = useState(null);
  const [openAlerts, setOpenAlerts] = useState([]);
  const [queue, setQueue] = useState([]);
  const [signal, setSignal] = useState(null);
  const [hlsSignal, setHlsSignal] = useState(null);
  const [stageMode, setStageMode] = useState('video'); // video | still

  const filteredCameras = useMemo(() => {
    const base = order(cameras);
    if (!routeFilter) return base;
    const matches = base.filter((c) => camRoute(c)?.code === routeFilter);
    return matches.length ? matches : base;
  }, [cameras, routeFilter]);

  const sel = filteredCameras.find((c) => c.id === selId) || filteredCameras[0];
  const kind = sourceKind(sel);
  const selRoute = camRoute(sel);
  const scene = useScene(sel?.id, kind === 'rtsp');
  const sceneLive = scene && scene.age_ms < FRESH_MS ? scene : null;

  useEffect(() => {
    run(() => api('/stats/series?hours=24&bucket_min=60')).then((s) => s && setAllSeries(s));
    run(() => api('/alerts?resolved=false&hours=24&limit=6')).then((a) => a && setOpenAlerts(a));
  }, [run, stats]);

  useEffect(() => {
    if (!sel) return;
    run(() => api(`/stats/series?hours=24&bucket_min=60&camera_id=${sel.id}`)).then(
      (s) => s && setCamSeries(s),
    );
    run(() => api(`/detections?camera_id=${sel.id}&limit=1`)).then(
      (p) => p && setLatest(p.detections[0] || null),
    );
  }, [run, sel?.id, sel?.last_seen_at]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    run(() => api('/detections?flagged=true&reviewed=false&hours=24&limit=3')).then(
      (p) => p && setQueue(p.detections),
    );
  }, [run, reviewTotal]);

  const selectCamera = useCallback((id) => {
    setSelId(id);
    setSignal(null);
    setHlsSignal(null);
  }, []);

  const resolveIncident = async (alert) => {
    const updated = await run(() => api(`/alerts/${alert.id}/resolve`, { method: 'POST' }));
    if (updated) {
      setOpenAlerts((prev) => prev.filter((a) => a.id !== alert.id));
      notify('Alert marked resolved.');
      refresh();
    }
  };

  const bh = busiestHour(allSeries);
  const peaks = (camSeries || []).map((p) => p.max_vehicles).filter((v) => v != null);
  const camPeak = peaks.length ? Math.max(...peaks) : null;
  const live = cameras.filter((c) => c.status === 'online').length;
  const accuracy = stats?.reviewed ? Math.round((100 * stats.confirmed) / stats.reviewed) : null;
  const today = new Date(now).toLocaleDateString([], {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  const selFlow = flow(sel?.status === 'online' ? sel.latest_vehicle_count : null, settings);
  const latestForSel = latest && latest.camera_id === sel?.id ? latest : null;
  const mix = mixFromReasoning(latestForSel?.reasoning);
  const selHealth = health(sel, now);

  const liveStreamTier =
    kind === 'rtsp'
      ? signal?.state === 'live'
        ? 'WebRTC live'
        : 'RTSP WebRTC'
      : stageMode === 'still'
        ? 'Analyzed frame'
        : hlsSignal?.tier === 'motion-fallback'
          ? 'Motion fallback'
          : hlsSignal?.tier === 'hls-relay'
            ? 'HLS relay'
            : hlsSignal?.state === 'live'
              ? 'Direct HLS'
              : 'Connecting';

  const liveAiCount =
    sceneLive?.vehicle_count ??
    (stageMode === 'video' && hlsSignal?.stats?.aiCount > 0 ? hlsSignal.stats.aiCount : null);

  const liveFps =
    kind === 'rtsp'
      ? signal?.stats?.fps != null
        ? `${signal.stats.fps} fps`
        : '—'
      : hlsSignal?.stats?.fps != null
        ? `${hlsSignal.stats.fps} fps`
        : '—';

  const liveLatency =
    kind === 'rtsp'
      ? signal?.stats?.rttMs != null
        ? `${signal.stats.rttMs} ms`
        : '—'
      : hlsSignal?.stats?.latencySec != null
        ? `${hlsSignal.stats.latencySec.toFixed(1)} s`
        : '—';

  return (
    <div className="stack">
      <div className="hello">
        <div>
          <span className="hello-date">{today}</span>
          <h1>{headline(cameras, settings)}</h1>
        </div>
        <div className="hello-actions">
          <a className="btn" href="#/wall">Open live wall</a>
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
          <span className="kpi-sub">{bh ? `peak ${bh.peak} vehicles in frame` : 'collecting samples'}</span>
        </div>
        <a className="kpi kpi-link" href="#/alerts">
          <span className="kpi-label">Open alerts</span>
          <span className={`kpi-value ${stats?.open_alerts ? 'tone-bad' : ''}`}>
            {num(stats?.open_alerts)}
          </span>
          <span className="kpi-sub">{stats ? `${stats.critical_alerts} critical in last 24 h` : ''}</span>
        </a>
        <a className="kpi kpi-link" href="#/review">
          <span className="kpi-label">Verified accuracy</span>
          <span className="kpi-value">{accuracy == null ? '—' : `${accuracy}%`}</span>
          <span className="kpi-sub">
            {accuracy == null
              ? 'review detections to calibrate'
              : `${stats.confirmed} of ${stats.reviewed} confirmed right`}
          </span>
        </a>
      </section>

      {!cameras.length && (
        <p className="card empty">
          No cameras registered yet. <a href="#/cameras">Add your first highway or RTSP camera</a>.
        </p>
      )}

      {sel && (
        <div className="atlas-grid">
          {/* Primary Live Video Monitor (65%) */}
          <section className="card atlas-monitor" aria-labelledby="sel-h">
            <div className="atlas-monitor-head">
              <div className="atlas-monitor-title">
                {selRoute && <RouteShield route={selRoute} size="lg" />}
                <div>
                  <h2 id="sel-h">{camTitle(sel)}</h2>
                  <div className="meta-inline">
                    {camSubtitle(sel) && <span>{camSubtitle(sel)}</span>}
                    {sceneLive ? (
                      <span>Edge YOLO live ({sceneLive.processing_time_ms} ms)</span>
                    ) : sel.last_seen_at ? (
                      <span>Analyzed {ago(sel.last_seen_at, now)}</span>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="stage-head-right">
                {kind === 'hls' && (
                  <div className="seg" role="group" aria-label="Monitor display mode">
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
                {sel.status === 'online' ? (
                  <span className={`state-text state-${selFlow.key}`}>{selFlow.label}</span>
                ) : (
                  <span className={`state-text state-${selHealth.tone}`}>{selHealth.label}</span>
                )}
              </div>
            </div>

            <div className="atlas-viewport">
              {kind === 'rtsp' ? (
                <LiveView
                  key={sel.id}
                  cameraId={sel.id}
                  title={camTitle(sel)}
                  onSignal={setSignal}
                  scene={sceneLive}
                />
              ) : kind === 'hls' && stageMode === 'video' ? (
                <HlsPlayer
                  key={sel.id}
                  cameraId={sel.id}
                  streamUrl={sel.rtsp_url}
                  posterUrl={sel.latest_frame_url}
                  title={camTitle(sel)}
                  vehicleCountHint={sel.latest_vehicle_count}
                  onSignal={setHlsSignal}
                  defaultAi
                />
              ) : sel.latest_frame_url ? (
                <a
                  href={sel.latest_frame_url}
                  target="_blank"
                  rel="noreferrer"
                  className="stage-still"
                >
                  <img
                    src={`${sel.latest_frame_url}${sel.latest_frame_url.includes('?') ? '&' : '?'}t=${Math.floor(now / 15000)}`}
                    alt={`Latest analyzed frame from ${camTitle(sel)}`}
                    referrerPolicy="no-referrer"
                  />
                  <span className="still-caption">Analyzed {ago(sel.last_seen_at, now)}</span>
                </a>
              ) : (
                <div className="stage-off">
                  <VideoOff size={28} aria-hidden="true" />
                  <span>{sel.status === 'error' ? sel.last_error : 'No frame yet'}</span>
                  <a href="#/cameras">Check stream settings</a>
                </div>
              )}
            </div>

            <dl className="atlas-tele-bar" aria-label="Active stream telemetry">
              <div className="atlas-tele-cell">
                <dt>Stream source</dt>
                <dd>{liveStreamTier}</dd>
              </div>
              <div className="atlas-tele-cell">
                <dt>Vehicles / AI</dt>
                <dd>
                  {sel.latest_vehicle_count ?? '—'}
                  {liveAiCount != null ? ` (${liveAiCount} live)` : ''}
                </dd>
              </div>
              <div className="atlas-tele-cell">
                <dt>Frame rate</dt>
                <dd>{liveFps}</dd>
              </div>
              <div className="atlas-tele-cell">
                <dt>Live delay</dt>
                <dd>{liveLatency}</dd>
              </div>
              <div className="atlas-tele-cell">
                <dt>24 h peak</dt>
                <dd>{camPeak ?? '—'}</dd>
              </div>
            </dl>

            {mix.length > 0 && (
              <div className="corridor-foot">
                <div className="label-list">
                  {mix.map((m) => (
                    <span key={m.label} className="label-item">
                      {m.n} {m.label}
                    </span>
                  ))}
                </div>
                <span className="mono">{num(sel.detection_count_24h)} detections 24h</span>
              </div>
            )}
          </section>

          {/* Interactive Fresno Highway Corridor Schematic & Table (35%) */}
          <CorridorSchematic
            cameras={filteredCameras}
            selectedId={sel.id}
            onSelect={selectCamera}
            settings={settings}
            routeFilter={routeFilter}
            onClearFilter={() => setRouteFilter('')}
          />
        </div>
      )}

      {/* Editorial 2-Column Analytics: 24h Traffic Density Chart + Active Incidents */}
      <div className="analytics-row">
        <TrafficChart cameraId={sel?.id} heavy={settings?.heavy_traffic_min} run={run} />

        <section className="card incident-card" aria-labelledby="inc-h">
          <div className="card-head">
            <div>
              <h2 id="inc-h">Active incidents</h2>
              <p className="muted small">Deduplicated congestion and roadway alerts</p>
            </div>
            <a href="#/alerts" className="see-all">All alerts</a>
          </div>

          {openAlerts.length === 0 ? (
            <div className="card-pad muted">
              No active incidents across monitored corridors in the last 24 hours.
            </div>
          ) : (
            <ul className="incident-list">
              {openAlerts.map((a) => {
                const cam = cameras.find((c) => c.id === a.camera_id);
                const rt = camRoute(cam || { name: a.camera_name });
                return (
                  <li key={a.id} className="incident-row">
                    <div className="incident-main">
                      <div className="incident-title">
                        {rt && <RouteShield route={rt} size="sm" />}
                        <span>{cam ? camTitle(cam) : a.camera_name}</span>
                        <span
                          className={`state-text ${
                            a.alert_level === 'red' ? 'state-jam' : 'state-heavy'
                          }`}
                        >
                          {a.alert_level === 'red' ? 'Critical' : 'Heavy'}
                        </span>
                      </div>
                      <span className="incident-sub">
                        {a.message} ({dayTime(a.last_seen_at || a.created_at)})
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onClick={() => resolveIncident(a)}
                      aria-label={`Resolve incident on ${cam ? camTitle(cam) : a.camera_name}`}
                    >
                      <Check size={13} aria-hidden="true" />
                      Resolve
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      <section aria-labelledby="rv-h" className="stack-sm">
        <div className="section-head">
          <h2 id="rv-h">Needs operator review</h2>
          <span className="muted">Confirmed and corrected labels train this corridor’s next detector.</span>
          {reviewTotal > 0 && (
            <a href="#/review" className="see-all">
              See all {num(reviewTotal)}
            </a>
          )}
        </div>
        {queue.length ? (
          <div className="review-grid">
            {queue.map((d) => (
              <ReviewCard
                key={d.id}
                d={d}
                run={run}
                cameraName={camTitle(
                  cameras.find((c) => c.id === d.camera_id) || { name: d.camera_name },
                )}
                onChange={(u) => {
                  setQueue((q) => q.map((x) => (x.id === u.id ? u : x)));
                  refresh();
                }}
              />
            ))}
          </div>
        ) : (
          <p className="card empty">Nothing waiting for review in the last 24 hours.</p>
        )}
      </section>

      <aside className="callout-dashed" aria-label="Built versus planned">
        <div className="callout-head">
          <span className="callout-label">BUILT VS PLANNED</span>
          <a href="#/docs" className="small">Read platform handbook</a>
        </div>
        <div className="callout-grid">
          <div className="callout-col">
            <h3>Built</h3>
            <p className="muted small">
              Live HLS + server relay + motion fallback, real-time AI vehicle boxes, 60s DVR scrub, 1+3 / 2x2 wall, corridor schematic, review queue, and Google Auth.
            </p>
          </div>
          <div className="callout-col">
            <h3>Planned</h3>
            <p className="muted small">
              Jetson fleet model OTA sync, edge license-plate redaction, webhook incident dispatchers, and multi-region corridor analytics exports.
            </p>
          </div>
        </div>
      </aside>
    </div>
  );
}
