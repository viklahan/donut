import React, { useMemo, useState } from 'react';
import { AlertTriangle, Maximize2, Minimize2, PauseCircle } from 'lucide-react';
import { ago, camRoute, camSubtitle, camTitle, flow, friendlyError } from '../util';
import HlsPlayer from '../components/HlsPlayer';
import LiveView from '../components/LiveView';
import RouteShield from '../components/RouteShield';

const FILTERS = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'live', label: 'Live', test: (c) => c.status === 'online' },
  {
    id: 'issues',
    label: 'Issues',
    test: (c) => c.status === 'offline' || c.status === 'error' || c.open_alerts > 0,
  },
];

const LAYOUTS = [
  { id: '1plus3', label: '1+3' },
  { id: '2x2', label: '2×2' },
  { id: '1x1', label: '1×1' },
];

const isHls = (c) => /\.m3u8(\?|$)/i.test(c?.rtsp_url || '');
const isRtsp = (c) => /^rtsps?:/i.test(c?.rtsp_url || '');

function Tile({ c, settings, now, mode, spotlight = false, onPromote }) {
  const route = camRoute(c);

  if (c.status === 'error' || c.status === 'offline') {
    return (
      <article className="tile tile-issue">
        <span className="tile-issue-head">
          <AlertTriangle size={16} aria-hidden="true" />
          {c.status === 'error' ? 'Stream error' : 'No frames'}
        </span>
        <span className="tile-name">{camTitle(c)}</span>
        <span className="tile-msg">
          {c.status === 'error'
            ? `${friendlyError(c.last_error)}. Retrying automatically.`
            : `Nothing received ${c.last_seen_at ? `since ${ago(c.last_seen_at, now)}` : 'yet'}.`}
        </span>
        <code className="tile-url">{c.rtsp_url}</code>
        <a className="btn btn-sm" href="#/cameras">Edit stream</a>
      </article>
    );
  }

  if (c.status === 'inactive') {
    return (
      <article className="tile tile-issue tile-idle">
        <span className="tile-issue-head">
          <PauseCircle size={16} aria-hidden="true" />
          Not monitoring
        </span>
        <span className="tile-name">{camTitle(c)}</span>
        <a className="btn btn-sm" href="#/cameras">Turn on</a>
      </article>
    );
  }

  const f = flow(c.latest_vehicle_count, settings);
  const level =
    c.open_alerts > 0
      ? { key: 'alert', label: `${c.open_alerts} alert${c.open_alerts > 1 ? 's' : ''}` }
      : { key: f.key, label: f.key === 'normal' ? 'Clear' : f.label };

  const playHls = mode === 'video' && isHls(c);
  const playRtsp = mode === 'video' && isRtsp(c);
  const snapSrc = c.latest_frame_url
    ? `${c.latest_frame_url}${c.latest_frame_url.includes('?') ? '&' : '?'}t=${Math.floor(now / 10000)}`
    : '';

  return (
    <article className="tile">
      <div className="tile-head-bar">
        <div className="tile-head-left">
          {route && <RouteShield route={route} size="sm" />}
          <span className="tile-name">{camTitle(c)}</span>
        </div>
        <div className="tile-head-left">
          <span className={`state-text state-${level.key === 'alert' ? 'jam' : level.key}`}>
            {level.label}
          </span>
          {onPromote && (
            <button type="button" className="tile-promote-btn" onClick={onPromote}>
              Focus
            </button>
          )}
        </div>
      </div>

      <div className="tile-media">
        {playRtsp ? (
          <LiveView cameraId={c.id} title={camTitle(c)} />
        ) : playHls ? (
          <HlsPlayer
            cameraId={c.id}
            streamUrl={c.rtsp_url}
            posterUrl={c.latest_frame_url}
            title={camTitle(c)}
            vehicleCountHint={c.latest_vehicle_count}
            compact={!spotlight}
            defaultAi={spotlight}
          />
        ) : snapSrc ? (
          <img src={snapSrc} alt={`Latest frame, ${camTitle(c)}`} referrerPolicy="no-referrer" />
        ) : (
          <div className="tile-noimg">Waiting for first frame</div>
        )}
        {!spotlight && (
          <span className="tile-live">
            {playHls ? 'Live HLS' : playRtsp ? 'WebRTC' : `Snapshot ${ago(c.last_seen_at, now)}`}
          </span>
        )}
      </div>

      <div className="tile-foot">
        <div className="tile-text">
          <span className="tile-where">{camSubtitle(c) || c.location || 'Fresno corridor'}</span>
        </div>
        <div className="tile-count">
          <span>{c.latest_vehicle_count ?? '—'}</span>
          <small>vehicles</small>
        </div>
      </div>
    </article>
  );
}

export default function Wall({ cameras, settings, now }) {
  const [filter, setFilter] = useState('all');
  const [layout, setLayout] = useState('1plus3'); // 1plus3 | 2x2 | 1x1
  const [mode, setMode] = useState('video'); // video | snapshots
  const [spotlightId, setSpotlightId] = useState(null);
  const [full, setFull] = useState(!!document.fullscreenElement);

  const shown = useMemo(
    () => cameras.filter(FILTERS.find((f) => f.id === filter).test),
    [cameras, filter],
  );

  const primary = shown.find((c) => c.id === spotlightId) || shown[0];
  const secondary = shown.filter((c) => c.id !== primary?.id);

  const toggleFull = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        setFull(false);
      } else {
        await document.documentElement.requestFullscreen();
        setFull(true);
      }
    } catch {
      // fullscreen blocked
    }
  };

  return (
    <div className="wall">
      <div className="wall-head">
        <div>
          <h1>Live wall</h1>
          <span className="wall-sub">
            {mode === 'video'
              ? 'Multi-stream HLS & WebRTC matrix with live AI overlays and DVR scrubbing'
              : 'Uncached corridor snapshots refreshing every 10 seconds'}
          </span>
        </div>

        <div className="wall-actions">
          <div className="seg" role="group" aria-label="Matrix layout">
            {LAYOUTS.map((l) => (
              <button
                key={l.id}
                type="button"
                className={layout === l.id ? 'on' : ''}
                aria-pressed={layout === l.id}
                onClick={() => setLayout(l.id)}
              >
                {l.label}
              </button>
            ))}
          </div>

          <div className="seg" role="group" aria-label="Playback mode">
            <button
              type="button"
              className={mode === 'video' ? 'on' : ''}
              aria-pressed={mode === 'video'}
              onClick={() => setMode('video')}
            >
              Live video
            </button>
            <button
              type="button"
              className={mode === 'snapshots' ? 'on' : ''}
              aria-pressed={mode === 'snapshots'}
              onClick={() => setMode('snapshots')}
            >
              Snapshots
            </button>
          </div>

          <div className="seg" role="group" aria-label="Filter cameras">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={filter === f.id ? 'on' : ''}
                aria-pressed={filter === f.id}
                onClick={() => setFilter(f.id)}
              >
                {f.label} <span className="seg-n">{cameras.filter(f.test).length}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={toggleFull}
            aria-label={full ? 'Exit full screen' : 'Full screen'}
          >
            {full ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
          </button>
        </div>
      </div>

      {!shown.length ? (
        <p className="card empty">No cameras match this filter.</p>
      ) : layout === '1plus3' && primary ? (
        <div className="wall-grid-1plus3">
          <div className="wall-spotlight-col">
            <Tile c={primary} settings={settings} now={now} mode={mode} spotlight />
          </div>
          {secondary.length > 0 && (
            <div className="wall-rail-col">
              {secondary.map((c) => (
                <Tile
                  key={c.id}
                  c={c}
                  settings={settings}
                  now={now}
                  mode={mode}
                  onPromote={() => setSpotlightId(c.id)}
                />
              ))}
            </div>
          )}
        </div>
      ) : layout === '1x1' ? (
        <div className="wall-grid-1x1">
          {shown.map((c) => (
            <Tile key={c.id} c={c} settings={settings} now={now} mode={mode} spotlight />
          ))}
        </div>
      ) : (
        <div className="wall-grid-2x2">
          {shown.map((c) => (
            <Tile
              key={c.id}
              c={c}
              settings={settings}
              now={now}
              mode={mode}
              onPromote={() => {
                setSpotlightId(c.id);
                setLayout('1plus3');
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
