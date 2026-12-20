import React, { useState } from 'react';
import { AlertTriangle, Maximize2, Minimize2, PauseCircle } from 'lucide-react';
import { ago, camSubtitle, camTitle, flow, friendlyError } from '../util';
import HlsPlayer from '../components/HlsPlayer';

const FILTERS = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'live', label: 'Live', test: c => c.status === 'online' },
  { id: 'issues', label: 'Issues', test: c => c.status === 'offline' || c.status === 'error' || c.open_alerts > 0 },
];

const isHls = (c) => /\.m3u8(\?|$)/i.test(c?.rtsp_url || '');

function Tile({ c, settings, now, mode }) {
  if (c.status === 'error' || c.status === 'offline') {
    return (
      <article className="tile tile-issue">
        <span className="tile-issue-head"><AlertTriangle size={16} aria-hidden="true" />
          {c.status === 'error' ? 'Stream error' : 'No frames'}</span>
        <span className="tile-name">{camTitle(c)}</span>
        <span className="tile-msg">
          {c.status === 'error' ? `${friendlyError(c.last_error)}. Retrying automatically.`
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
        <span className="tile-issue-head"><PauseCircle size={16} aria-hidden="true" />Not monitoring</span>
        <span className="tile-name">{camTitle(c)}</span>
        <a className="btn btn-sm" href="#/cameras">Turn on</a>
      </article>
    );
  }
  const f = flow(c.latest_vehicle_count, settings);
  const level = c.open_alerts > 0
    ? { key: 'alert', label: `${c.open_alerts} alert${c.open_alerts > 1 ? 's' : ''}` }
    : { key: f.key, label: f.key === 'normal' ? 'Normal' : f.label };
  const playVideo = mode === 'video' && isHls(c);
  const snapSrc = c.latest_frame_url
    ? `${c.latest_frame_url}${c.latest_frame_url.includes('?') ? '&' : '?'}t=${Math.floor(now / 10000)}`
    : '';

  return (
    <article className="tile">
      <div className="tile-media">
        {playVideo ? (
          <HlsPlayer
            cameraId={c.id}
            streamUrl={c.rtsp_url}
            posterUrl={c.latest_frame_url}
            title={camTitle(c)}
            compact
          />
        ) : snapSrc ? (
          <img src={snapSrc} alt={`Latest frame, ${camTitle(c)}`} referrerPolicy="no-referrer" />
        ) : (
          <div className="tile-noimg">Waiting for first frame</div>
        )}
        <span className="tile-live">{playVideo ? 'Live HLS' : `Snapshot ${ago(c.last_seen_at, now)}`}</span>
        <span className={`tile-level lv-${level.key}`}>{level.label}</span>
      </div>
      <div className="tile-foot">
        <div className="tile-text">
          <span className="tile-name">{camTitle(c)}</span>
          <span className="tile-where">{camSubtitle(c)}</span>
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
  const [mode, setMode] = useState('video'); // video | snapshots
  const [full, setFull] = useState(!!document.fullscreenElement);
  const shown = cameras.filter(FILTERS.find(f => f.id === filter).test);

  const toggleFull = async () => {
    try {
      if (document.fullscreenElement) { await document.exitFullscreen(); setFull(false); }
      else { await document.documentElement.requestFullscreen(); setFull(true); }
    } catch { /* not allowed in this browser */ }
  };

  return (
    <div className="wall">
      <div className="wall-head">
        <div>
          <h1>Live wall</h1>
          <span className="wall-sub">
            {mode === 'video'
              ? 'Streaming live HLS video directly in your browser'
              : 'Snapshots refresh every 10 seconds'}
          </span>
        </div>
        <div className="wall-actions">
          <div className="seg" role="group" aria-label="Playback mode">
            <button type="button" className={mode === 'video' ? 'on' : ''} aria-pressed={mode === 'video'} onClick={() => setMode('video')}>
              Live video
            </button>
            <button type="button" className={mode === 'snapshots' ? 'on' : ''} aria-pressed={mode === 'snapshots'} onClick={() => setMode('snapshots')}>
              Snapshots
            </button>
          </div>
          <div className="seg" role="group" aria-label="Filter cameras">
            {FILTERS.map(f => (
              <button key={f.id} className={filter === f.id ? 'on' : ''} aria-pressed={filter === f.id}
                      onClick={() => setFilter(f.id)}>
                {f.label} <span className="seg-n">{cameras.filter(f.test).length}</span>
              </button>
            ))}
          </div>
          <button className="icon-btn" onClick={toggleFull} aria-label={full ? 'Exit full screen' : 'Full screen'}>
            {full ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
          </button>
        </div>
      </div>
      {shown.length
        ? <div className="wall-grid">{shown.map(c => <Tile key={c.id} c={c} settings={settings} now={now} mode={mode} />)}</div>
        : <p className="card empty">No cameras match this filter.</p>}
    </div>
  );
}
