import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, Pencil } from 'lucide-react';
import { api } from '../api';
import { ago, camTitle, health, num } from '../util';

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

export default function Cameras({ cameras, now, run, refresh, notify }) {
  const [catalog, setCatalog] = useState([]);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(null);
  const [route, setRoute] = useState('');

  useEffect(() => {
    fetch('/fresno-cameras.json').then(r => r.json()).then(setCatalog).catch(() => setCatalog([]));
  }, []);

  const registered = useMemo(() => new Set(cameras.map(c => c.rtsp_url)), [cameras]);
  const routes = useMemo(() => [...new Set(catalog.map(c => c.route))].sort(), [catalog]);
  const available = catalog.filter(c => !registered.has(c.stream_url) && (!route || c.route === route));

  const toggle = async (c) => {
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

  return (
    <div className="stack">
      <div className="hello">
        <div>
          <p className="eyebrow">Cameras</p>
          <h1>{cameras.length} camera{cameras.length === 1 ? '' : 's'} connected</h1>
        </div>
      </div>

      <section className="card" aria-labelledby="mine-h">
        <div className="card-head"><h2 id="mine-h">Your cameras</h2></div>
        {!cameras.length && <p className="empty">None yet. Add one from the Caltrans list below or by URL.</p>}
        <ul className="cam-table">
          {cameras.map(c => {
            const h = health(c, now);
            return (
              <li key={c.id} className="cam-trow">
                <div className="cam-trow-main">
                  <span className={`dot dot-${h.tone}`} aria-hidden="true" />
                  <div className="cam-trow-text">
                    <strong>{camTitle(c)}</strong>
                    <span className={`small tone-${h.tone}`}>{h.label}
                      {c.status === 'error' && c.last_error ? <span className="muted"> · {c.last_error}</span> : null}
                    </span>
                    <code className="url">{c.rtsp_url}</code>
                  </div>
                  <div className="cam-trow-stats muted small">
                    <span>{num(c.detection_count_24h)} detections / 24 h</span>
                    <span>last frame {ago(c.last_seen_at, now)}</span>
                  </div>
                  <div className="cam-trow-actions">
                    <label className="switch">
                      <input type="checkbox" checked={c.is_active} disabled={busy === c.id} onChange={() => toggle(c)} />
                      <span>Monitor</span>
                    </label>
                    <button className="icon-btn" aria-label={`Edit ${camTitle(c)}`} onClick={() => setEditing(editing === c.id ? null : c.id)}>
                      <Pencil size={16} /></button>
                    <button className="icon-btn icon-danger" aria-label={`Delete ${camTitle(c)}`} disabled={busy === c.id} onClick={() => remove(c)}>
                      <Trash2 size={16} /></button>
                  </div>
                </div>
                {editing === c.id && <EditRow c={c} run={run} onDone={(saved) => { setEditing(null); if (saved) { notify('Camera updated.'); refresh(); } }} />}
              </li>
            );
          })}
        </ul>
      </section>

      <AddCustom run={run} onDone={(u) => { notify(`${camTitle(u)} added.`); refresh(); }} />

      <section className="card" aria-labelledby="cat-h">
        <div className="card-head">
          <h2 id="cat-h">Caltrans cameras, Fresno County</h2>
          <label className="select"><span className="sr">Route</span>
            <select value={route} onChange={e => setRoute(e.target.value)}>
              <option value="">All routes</option>
              {routes.map(r => <option key={r}>{r}</option>)}
            </select>
          </label>
        </div>
        {!available.length ? <p className="empty">{catalog.length ? 'All of these are already added.' : 'Catalog unavailable.'}</p> : (
          <ul className="catalog">
            {available.map(cam => (
              <li key={cam.slug} className="catalog-row">
                <div><strong>{camTitle(cam)}</strong><span className="muted small"> · {cam.location}</span></div>
                <button className="btn btn-sm" disabled={busy === cam.slug} onClick={() => addFromCatalog(cam)}>
                  <Plus size={14} /> Add
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
