import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { camTitle, dayTime, num } from '../util';

const LEVEL = { red: 'Red alert', yellow: 'Yellow alert', green: 'Normal' };

export default function Alerts({ cameras, stats, run, notify, refresh }) {
  const [show, setShow] = useState('open');
  const [camId, setCamId] = useState('');
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(null);
  const [confirmStale, setConfirmStale] = useState(false);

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
    if (u) {
      setRows(r => (show === 'open' && u.resolved ? r.filter(x => x.id !== u.id) : r.map(x => (x.id === u.id ? u : x))));
      refresh();
    }
  };

  const resolveStale = async () => {
    setConfirmStale(false);
    const r = await run(() => api('/alerts/resolve-stale', { method: 'POST', body: { older_than_hours: 24 } }));
    if (r) {
      notify(`Resolved ${num(r.resolved)} stale alert${r.resolved === 1 ? '' : 's'}.`);
      load();
      refresh();
    }
  };

  const camName = (a) => camTitle(cameras.find(c => c.id === a.camera_id) || { name: a.camera_name });

  return (
    <div className="stack">
      <div className="hello">
        <div>
          <h1>{stats?.open_alerts ? `${num(stats.open_alerts)} open alert${stats.open_alerts === 1 ? '' : 's'}` : 'No open alerts'}</h1>
          <p className="lede">Repeated alerts from the same camera within 10 minutes fold into a single incident.</p>
        </div>
        {show === 'open' && stats?.open_alerts > 0 && (
          <div className="hello-actions">
            {confirmStale ? (
              <>
                <button type="button" className="btn btn-primary btn-sm" onClick={resolveStale}>Confirm resolve stale</button>
                <button type="button" className="btn btn-sm" onClick={() => setConfirmStale(false)}>Cancel</button>
              </>
            ) : (
              <button type="button" className="btn btn-sm" onClick={() => setConfirmStale(true)}>
                Resolve quiet alerts (24 h)
              </button>
            )}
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

      {!rows ? <p className="card empty">Loading alerts…</p>
        : !rows.length ? <p className="card empty">{show === 'open' ? 'All clear. No incidents need attention.' : 'No resolved alerts yet.'}</p>
        : (
          <ul className="alert-list">
            {rows.map(a => (
              <li key={a.id} className="alert-row">
                {a.frame_url
                  ? <a href={a.frame_url} target="_blank" rel="noreferrer" className="alert-img">
                      <img src={a.frame_url} alt="" loading="lazy" referrerPolicy="no-referrer"
                           onError={e => { e.currentTarget.style.visibility = 'hidden'; }} />
                    </a>
                  : <span className="alert-img" />}
                <div className="alert-text">
                  <div className="alert-top">
                    <span className={`state-text state-${a.alert_level}`}>{LEVEL[a.alert_level]}</span>
                    <strong>{camName(a)}</strong>
                    {a.occurrences > 1 && <span className="muted small mono">fired {a.occurrences}x</span>}
                  </div>
                  <p className="alert-msg">{a.message}</p>
                  <div className="meta-inline">
                    <span>First {dayTime(a.created_at)}</span>
                    {a.last_seen_at && a.last_seen_at !== a.created_at && <span>Last {dayTime(a.last_seen_at)}</span>}
                    {a.resolved && <span>Resolved {dayTime(a.resolved_at)}</span>}
                    {!a.resolved && a.acknowledged && <span>Acknowledged by {a.acknowledged_by || 'operator'}</span>}
                  </div>
                </div>
                {!a.resolved && (
                  <div className="alert-actions">
                    {!a.acknowledged && <button className="btn btn-sm" disabled={busy === a.id} onClick={() => act(a, 'acknowledge')}>Acknowledge</button>}
                    <button className="btn btn-sm btn-primary" disabled={busy === a.id} onClick={() => act(a, 'resolve')}>Resolve</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      {rows?.length === 200 && <p className="muted small">Showing the newest 200 incidents.</p>}
    </div>
  );
}
