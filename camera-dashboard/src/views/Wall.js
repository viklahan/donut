import React, { useState } from 'react';
import { AlertTriangle, Maximize2, Minimize2, PauseCircle } from 'lucide-react';
import { ago, camSubtitle, camTitle, flow, friendlyError } from '../util';

const FILTERS = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'live', label: 'Live', test: c => c.status === 'online' },
  { id: 'issues', label: 'Issues', test: c => c.status === 'offline' || c.status === 'error' || c.open_alerts > 0 },
];

function Tile({ c, settings, now }) {
  if (c.status === 'error' || c.status === 'offline') {
    return (
      <article className="tile tile-issue">
        <span className="tile-issue-head"><AlertTriangle size={16} aria-hidden="true" />
          {c.status === 'error' ? 'STREAM ERROR' : 'NO FRAMES'}</span>
        <span className="tile-name">{camTitle(c)}</span>
        <span className="tile-msg">
          {c.status === 'error' ? `${friendlyError(c.last_error)}. Retrying automatically.`
            : `Nothing received ${c.last_seen_at ? `since ${ago(c.last_seen_at, now)}` : 'yet'}.`}
        </span>
        <code className="tile-url">{c.rtsp_url}</code>
        <a className="tile-btn" href="#/cameras">Edit stream</a>
      </article>
    );
  }
  if (c.status === 'inactive') {
    return (
      <article className="tile tile-issue tile-idle">
        <span className="tile-issue-head"><PauseCircle size={16} aria-hidden="true" />NOT MONITORING</span>
        <span className="tile-name">{camTitle(c)}</span>
        <a className="tile-btn" href="#/cameras">Turn on</a>
      </article>
    );
  }
  const f = flow(c.latest_vehicle_count, settings);
  const level = c.open_alerts > 0 ? { key: 'alert', label: `${c.open_alerts} ALERT${c.open_alerts > 1 ? 'S' : ''}` }
    : { key: f.key, label: f.key === 'normal' ? 'NORMAL' : f.label.toUpperCase() };
  return (
    <article className="tile">
      <div className="tile-media">
        {c.latest_frame_url
          ? <img src={c.latest_frame_url} alt={`Latest frame, ${camTitle(c)}`} />
          : <div className="tile-noimg">Waiting for first frame</div>}
        <span className="tile-live"><span className="dot" />LIVE · {ago(c.last_seen_at, now)}</span>
        <span className={`tile-level lv-${level.key}`}>{level.label}</span>
      </div>
      <div className="tile-foot">
        <div className="tile-text">
          <span className="tile-name">{camTitle(c)}</span>
          <span className="tile-where">{camSubtitle(c)}</span>
        </div>
        <div className="tile-count">
          <span>{c.latest_vehicle_count ?? '—'}</span>
          <small>vehicles now</small>
        </div>
      </div>
    </article>
  );
}

export default function Wall({ cameras, settings, now }) {
  const [filter, setFilter] = useState('all');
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
        <h1>Live wall</h1>
        <span className="wall-sub">Frames refresh every 10 s</span>
        <div className="wall-seg" role="group" aria-label="Filter cameras">
          {FILTERS.map(f => (
            <button key={f.id} className={filter === f.id ? 'on' : ''} aria-pressed={filter === f.id}
                    onClick={() => setFilter(f.id)}>
              {f.label} {cameras.filter(f.test).length}
            </button>
          ))}
        </div>
        <button className="wall-full" onClick={toggleFull} aria-label={full ? 'Exit full screen' : 'Full screen'}>
          {full ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
        </button>
      </div>
      {shown.length
        ? <div className="wall-grid">{shown.map(c => <Tile key={c.id} c={c} settings={settings} now={now} />)}</div>
        : <p className="wall-empty">No cameras match this filter.</p>}
    </div>
  );
}
