import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { camTitle, dayTime, num } from '../util';

const LEVEL = { red: 'Red', yellow: 'Yellow', green: 'Green' };

export default function Alerts({ cameras, stats, run, notify, refresh }) {
  const [show, setShow] = useState('open');
  const [camId, setCamId] = useState('');
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => {
    const q = new URLSearchParams({ limit: '200', resolved: show === 'open' ? 'false' : 'true' });
    if (camId) q.set('camera_id', camId);
    return run(() => api(`/alerts?${q}`)).then(a => a && setRows(a));
  }, [show, camId, run]);

  useEffect(() => { setRows(null); load(); }, [load]);
  useEffect(() => { const id = setInterval(load, 15000); return () => clearInterval(id); }, [load]);

  const act = async (a, verb) => {
    setBusy(a.id);
    const u = await run(() => api(`/alerts/${a.id}/${verb}`, { method: 'POST' }));
    setBusy(null);
    if (u) { setRows(r => (show === 'open' && u.resolved ? r.filter(x => x.id !== u.id) : r.map(x => (x.id === u.id ? u : x)))); refresh(); }
  };

  const resolveStale = async () => {
    if (!window.confirm('Resolve every open alert that hasn’t fired again in the last 24 hours?')) return;
    const r = await run(() => api('/alerts/resolve-stale', { method: 'POST', body: { older_than_hours: 24 } }));
    if (r) { notify(`Resolved ${num(r.resolved)} stale alert${r.resolved === 1 ? '' : 's'}.`); load(); refresh(); }
  };

  const camName = (a) => camTitle(cameras.find(c => c.id === a.camera_id) || { name: a.camera_name });

  return (
    <div className="stack">
      <div className="hello">
        <div>
          <p className="eyebrow">Alerts</p>
          <h1>{stats?.open_alerts ? `${num(stats.open_alerts)} open alert${stats.open_alerts === 1 ? '' : 's'}` : 'No open alerts'}</h1>
        </div>
        {show === 'open' && stats?.open_alerts > 0 && (
          <div className="hello-actions">
            <button className="btn" onClick={resolveStale}>Resolve alerts quiet for 24 h</button>
          </div>
        )}
      </div>

      <div className="filters">
        <div className="seg" role="group" aria-label="Show">
          <button className={show === 'open' ? 'on' : ''} aria-pressed={show === 'open'} onClick={() => setShow('open')}>Open</button>
          <button className={show === 'resolved' ? 'on' : ''} aria-pressed={show === 'resolved'} onClick={() => setShow('resolved')}>Resolved</button>
        </div>
        <label className="select">
          <span className="sr">Camera</span>
          <select value={camId} onChange={e => setCamId(e.target.value)}>
            <option value="">All cameras</option>
            {cameras.map(c => <option key={c.id} value={c.id}>{camTitle(c)}</option>)}
          </select>
        </label>
      </div>

      {!rows ? <p className="card empty">Loading…</p>
        : !rows.length ? <p className="card empty">{show === 'open' ? 'All clear. Nothing needs attention.' : 'No resolved alerts yet.'}</p>
        : (
          <ul className="alert-list">
            {rows.map(a => (
              <li key={a.id} className={`card alert-row lvl-${a.alert_level}`}>
                {a.frame_url
                  ? <a href={a.frame_url} target="_blank" rel="noreferrer" className="alert-img"><img src={a.frame_url} alt="" loading="lazy"
                      onError={e => { e.currentTarget.style.visibility = 'hidden'; }} /></a>
                  : <span className="alert-img" />}
                <div className="alert-text">
                  <div className="alert-top">
                    <span className={`tag tag-${a.alert_level}`}>{LEVEL[a.alert_level]}</span>
                    <strong>{camName(a)}</strong>
                    {a.occurrences > 1 && <span className="muted">fired {a.occurrences}×</span>}
                  </div>
                  <p className="alert-msg">{a.message}</p>
                  <p className="muted small">
                    First {dayTime(a.created_at)}
                    {a.last_seen_at && a.last_seen_at !== a.created_at ? ` · last ${dayTime(a.last_seen_at)}` : ''}
                    {a.resolved ? ` · resolved ${dayTime(a.resolved_at)}` : a.acknowledged ? ` · acknowledged by ${a.acknowledged_by || 'someone'}` : ''}
                  </p>
                </div>
                {!a.resolved && (
                  <div className="alert-actions">
                    {!a.acknowledged && <button className="btn" disabled={busy === a.id} onClick={() => act(a, 'acknowledge')}>Acknowledge</button>}
                    <button className="btn btn-primary" disabled={busy === a.id} onClick={() => act(a, 'resolve')}>Resolve</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      {rows?.length === 200 && <p className="muted small">Showing the newest 200.</p>}
    </div>
  );
}
