import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { camTitle, num } from '../util';
import ReviewCard from '../components/ReviewCard';

const MODES = [
  { id: 'todo', label: 'Needs review', q: { flagged: 'true', reviewed: 'false' } },
  { id: 'done', label: 'Reviewed', q: { reviewed: 'true' } },
  { id: 'all', label: 'All flagged', q: { flagged: 'true' } },
];
const PAGE = 24;

export default function Review({ cameras, stats, run, refresh }) {
  const [mode, setMode] = useState('todo');
  const [camId, setCamId] = useState('');
  const [hours, setHours] = useState('24');
  const [rows, setRows] = useState(null);
  const [total, setTotal] = useState(0);

  const load = useCallback(async (offset = 0) => {
    const q = new URLSearchParams({ ...MODES.find(m => m.id === mode).q, limit: String(PAGE), offset: String(offset) });
    if (camId) q.set('camera_id', camId);
    if (hours) q.set('hours', hours);
    const p = await run(() => api(`/detections?${q}`));
    if (!p) return;
    setTotal(p.total);
    setRows(r => (offset ? [...(r || []), ...p.detections] : p.detections));
  }, [mode, camId, hours, run]);

  useEffect(() => { setRows(null); load(0); }, [load]);

  const accuracy = stats?.reviewed ? Math.round((100 * stats.confirmed) / stats.reviewed) : null;

  return (
    <div className="stack">
      <div className="hello">
        <div>
          <p className="eyebrow">Review</p>
          <h1>Teach the model what it got wrong</h1>
          <p className="lede">
            Check what the model flagged. Confirm it, mark a false alarm, or fix the labels.
            Your answers are saved with each frame and build the training set for a model tuned to these cameras.
          </p>
        </div>
        <div className="card kpi kpi-compact">
          <span className="kpi-label">Accuracy, last 24 h</span>
          <span className="kpi-value">{accuracy == null ? '—' : `${accuracy}%`}</span>
          <span className="kpi-sub">{stats?.reviewed ? `${stats.reviewed} reviewed` : 'nothing reviewed yet'}</span>
        </div>
      </div>

      <div className="filters">
        <div className="seg" role="group" aria-label="Show">
          {MODES.map(m => (
            <button key={m.id} className={mode === m.id ? 'on' : ''} aria-pressed={mode === m.id}
                    onClick={() => setMode(m.id)}>{m.label}</button>
          ))}
        </div>
        <label className="select"><span className="sr">Camera</span>
          <select value={camId} onChange={e => setCamId(e.target.value)}>
            <option value="">All cameras</option>
            {cameras.map(c => <option key={c.id} value={c.id}>{camTitle(c)}</option>)}
          </select>
        </label>
        <label className="select"><span className="sr">Period</span>
          <select value={hours} onChange={e => setHours(e.target.value)}>
            <option value="24">Last 24 hours</option>
            <option value="168">Last 7 days</option>
            <option value="720">Last 30 days</option>
            <option value="">All time</option>
          </select>
        </label>
        <span className="muted">{rows ? `${num(total)} frame${total === 1 ? '' : 's'}` : ''}</span>
      </div>

      {!rows ? <p className="card empty">Loading…</p>
        : !rows.length ? <p className="card empty">{mode === 'todo' ? 'You’re all caught up.' : 'Nothing here yet.'}</p>
        : (
          <div className="review-grid">
            {rows.map(d => (
              <ReviewCard key={d.id} d={d} run={run}
                          cameraName={camTitle(cameras.find(c => c.id === d.camera_id) || { name: d.camera_name })}
                          onChange={u => { setRows(r => r.map(x => (x.id === u.id ? u : x))); refresh(); }} />
            ))}
          </div>
        )}
      {rows && rows.length < total && (
        <div className="center"><button className="btn" onClick={() => load(rows.length)}>Load more</button></div>
      )}
    </div>
  );
}
