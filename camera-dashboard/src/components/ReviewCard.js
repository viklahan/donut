import React, { useState } from 'react';
import { api } from '../api';
import { camTitle, dayTime, reviewQuestion } from '../util';

/**
 * One flagged detection a person can confirm, reject, or relabel.
 * Every answer is stored on the detection and becomes training data.
 */
export default function ReviewCard({ d, run, onChange, cameraName }) {
  const [editing, setEditing] = useState(false);
  const [labels, setLabels] = useState('');
  const [busy, setBusy] = useState(false);
  const { tag, q } = reviewQuestion(d);

  const patch = async (body) => {
    setBusy(true);
    const u = await run(() => api(`/detections/${d.id}`, { method: 'PATCH', body }));
    setBusy(false);
    if (u) onChange(u);
  };

  const reviewed = !!d.reviewed_at;
  const verdict = d.is_false_alarm ? 'Marked wrong' : d.corrected_objects ? 'Labels corrected' : 'Confirmed correct';
  const level = d.alert_level;

  return (
    <article className="card review-card">
      {d.frame_url
        ? <a href={d.frame_url} target="_blank" rel="noreferrer" className="review-img">
            <img src={d.frame_url} alt={`Frame from ${cameraName || d.camera_name} flagged as ${tag}`} loading="lazy"
                 referrerPolicy="no-referrer"
                 onError={e => { e.currentTarget.parentElement.classList.add('img-missing'); }} />
          </a>
        : <div className="review-img img-missing" />}
      <div className="review-body">
        <div className="review-meta">
          <span className={`state-text state-${level}`}>{tag}</span>
          <span className="meta-inline">
            <span>{dayTime(d.created_at)}</span>
            <span>{cameraName || camTitle({ name: d.camera_name })}</span>
          </span>
        </div>
        <p className="review-q">{q}</p>
        <p className="review-objs">
          Model saw: {(d.objects || []).join(', ') || 'nothing'}
          {d.corrected_objects && <><br />You said: <strong>{d.corrected_objects.join(', ')}</strong></>}
        </p>

        {reviewed && !editing ? (
          <div className="review-done">
            <span className={`verdict-text ${d.is_false_alarm ? 'verdict-bad' : 'verdict-good'}`}>{verdict}</span>
            <button className="link-btn" disabled={busy}
                    onClick={() => patch({ confirmed: false, is_false_alarm: false, corrected_objects: [] })}>Undo</button>
          </div>
        ) : editing ? (
          <form className="review-edit" onSubmit={e => { e.preventDefault(); setEditing(false);
            patch({ corrected_objects: labels.split(',').map(s => s.trim()).filter(Boolean) }); }}>
            <label className="field">
              <span>What is actually in the frame? (comma-separated)</span>
              <input value={labels} onChange={e => setLabels(e.target.value)} autoFocus
                     placeholder="white car, red truck" />
            </label>
            <div className="btn-row">
              <button type="submit" className="btn btn-primary" disabled={busy || !labels.trim()}>Save labels</button>
              <button type="button" className="btn" onClick={() => setEditing(false)}>Cancel</button>
            </div>
          </form>
        ) : (
          <>
            <div className="btn-row">
              <button className="btn btn-grow" disabled={busy} onClick={() => patch({ confirmed: true })}>Yes, correct</button>
              <button className="btn btn-grow" disabled={busy} onClick={() => patch({ is_false_alarm: true })}>No, false alarm</button>
            </div>
            <button className="link-btn" onClick={() => { setLabels((d.objects || []).join(', ')); setEditing(true); }}>
              Fix the labels instead
            </button>
          </>
        )}
      </div>
    </article>
  );
}
