import React, { useEffect, useState } from 'react';
import { X, Play, Pause, Zap } from 'lucide-react';
import { api } from '../api';

const KEYS = ['interval_sec', 'conf_thresh', 'heavy_traffic_min', 'traffic_jam_min'];

function Slider({ id, label, hint, value, min, max, step, unit, onChange, fmt = v => v }) {
  return (
    <div className="slider">
      <div className="slider-top">
        <label htmlFor={id}>{label}</label>
        <output htmlFor={id}>{fmt(value)}{unit}</output>
      </div>
      <input id={id} type="range" min={min} max={max} step={step} value={value}
             onChange={e => onChange(Number(e.target.value))} />
      {hint && <p className="slider-hint">{hint}</p>}
    </div>
  );
}

export default function SettingsPanel({ settings, onClose, onSaved, run, notify, triggerNow }) {
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);
  const set = (k) => (v) => setDraft(d => ({ ...d, [k]: v }));
  const dirty = KEYS.some(k => draft[k] !== settings[k]);
  const invalid = draft.traffic_jam_min <= draft.heavy_traffic_min;

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async () => {
    setSaving(true);
    const body = Object.fromEntries(KEYS.map(k => [k, draft[k]]));
    const u = await run(() => api('/settings', { method: 'PATCH', body }));
    setSaving(false);
    if (u) { onSaved(u); setDraft(u); notify('Analyzer settings saved.'); }
  };

  const togglePause = async () => {
    const u = await run(() => api('/settings', { method: 'PATCH', body: { paused: !settings.paused } }));
    if (u) { onSaved(u); setDraft(d => ({ ...d, paused: u.paused })); }
  };

  return (
    <div className="scrim" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-labelledby="settings-h">
        <div className="drawer-head">
          <h2 id="settings-h">Analyzer</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>

        <div className="drawer-status">
          <span className={`dot ${settings.paused ? 'dot-idle' : 'dot-good'}`} />
          {settings.paused ? 'Paused. No frames are being analysed.' : (settings.live_cameras
            ? `Running on the Jetson. ${settings.live_cameras} live, the rest every ${settings.interval_sec} s.`
            : `Running on the Jetson, every ${settings.interval_sec} s per camera.`)}
        </div>
        <div className="btn-row">
          <button className="btn btn-grow" onClick={togglePause}>
            {settings.paused ? <><Play size={16} /> Resume</> : <><Pause size={16} /> Pause</>}
          </button>
          <button className="btn btn-grow" onClick={triggerNow} disabled={settings.paused}>
            <Zap size={16} /> Analyze now
          </button>
        </div>

        <h3 className="drawer-sub">Detection</h3>
        <Slider id="s-int" label="Save to history every" unit=" s" value={draft.interval_sec} min={5} max={300} step={5}
                onChange={set('interval_sec')}
                hint="Live cameras are analysed every second and saved at this interval, or at once when the alert level rises. Other cameras are checked at this interval." />
        <Slider id="s-conf" label="Confidence threshold" value={draft.conf_thresh} min={0.1} max={0.9} step={0.01}
                fmt={v => v.toFixed(2)} onChange={set('conf_thresh')}
                hint="Higher means fewer, surer detections. Raise it if night frames give false alarms." />

        <h3 className="drawer-sub">Alerts</h3>
        <Slider id="s-heavy" label="Heavy traffic at" unit=" vehicles" value={draft.heavy_traffic_min} min={3} max={150} step={1}
                onChange={set('heavy_traffic_min')} />
        <Slider id="s-jam" label="Traffic jam at" unit=" vehicles" value={draft.traffic_jam_min} min={5} max={200} step={1}
                onChange={set('traffic_jam_min')} />
        {invalid && <p className="form-error" role="alert">Traffic jam must be more vehicles than heavy traffic.</p>}

        <div className="drawer-foot">
          <button className="btn" onClick={() => setDraft(settings)} disabled={!dirty || saving}>Reset</button>
          <button className="btn btn-primary" onClick={save} disabled={!dirty || saving || invalid}>
            {saving ? 'Saving…' : dirty ? 'Save changes' : 'Saved'}
          </button>
        </div>
      </aside>
    </div>
  );
}
