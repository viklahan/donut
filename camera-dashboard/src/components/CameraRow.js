import React, { useEffect, useState } from 'react';
import { AlertTriangle, Camera, CameraOff, Check, ChevronDown, Copy, Plus, RefreshCw } from 'lucide-react';
import { camTitle, ago } from '../util';
import { fmtDelay, fmtMs, statusOf, view } from '../liveness';

/** Dot + label; `pill` adds the soft fill used inside the preview panel. */
export function StatusLabel({ k, pill = false }) {
  const s = statusOf(k);
  return (
    <span className={`live-label tone-${s.tone}${pill ? ' live-pill' : ''}`}>
      <span className={`dot dot-${s.tone}${k === 'checking' ? ' dot-pulse' : ''}`} aria-hidden="true" />{s.label}
    </span>
  );
}

function CopyUrl({ url, name }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); } catch { /* clipboard blocked: leave the label */ }
  };
  return (
    <div className="url-box">
      <code title={url}>{url}</code>
      <button type="button" className="btn btn-xs" onClick={copy}
              aria-label={copied ? 'Stream URL copied' : `Copy stream URL for ${name}`}>
        <Copy size={13} aria-hidden="true" />{copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

/** The 16:9 still: skeleton while checking, prompt before any check, image, or a broken-image box. */
function Still({ cam, v, stamp, onRetry }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [stamp]);
  const name = camTitle(cam);
  let body;
  if (v.key === 'checking') body = <div className="still-skel" role="img" aria-label={`Loading still from ${name}`} />;
  else if (v.key === 'unchecked' || v.key === 'failed') {
    body = (
      <div className="still-msg" role="img" aria-label={`No still loaded for ${name}`}>
        <Camera size={24} aria-hidden="true" /><span>Run a check to load the latest still</span>
      </div>
    );
  } else if (broken || v.thumbOk === false) {
    body = (
      <div className="still-msg still-broken" role="img" aria-label={`Still from ${name} failed to load`}>
        <CameraOff size={24} aria-hidden="true" /><strong>Thumbnail failed to load</strong>
        <button type="button" className="link-btn" onClick={onRetry}>Retry</button>
      </div>
    );
  } else {
    body = (
      <>
        <img src={`${cam.thumb_url}${cam.thumb_url.includes('?') ? '&' : '?'}t=${stamp}`} alt={`Latest still from ${name}`}
             onError={() => setBroken(true)} />
        {v.thumbAge && <span className="still-chip"><span className={`dot dot-${statusOf(v.key).tone}`} aria-hidden="true" />Captured {v.thumbAge} ago</span>}
      </>
    );
  }
  let note = '';
  if (v.thumbError) note = `Still image: ${v.thumbError}.`;
  else if (v.key === 'live' || v.key === 'stale') note = 'Caltrans refreshes this still every 1–2 min.';
  return (
    <div className="still-col">
      <div className="still">{body}</div>
      {note && <span className="small muted">{note}</span>}
    </div>
  );
}

/**
 * One Caltrans catalog camera: a collapsed row (name, route, status, Add)
 * that opens into a preview with the still, the verdict and the probe details.
 */
export default function CameraRow({ cam, added, check, open, onToggle, onRefresh, onAdd, busy, now }) {
  const v = view(check);
  const name = camTitle(cam);
  const panelId = `cam-panel-${cam.slug}`;
  const checking = v.key === 'checking';
  const response = checking ? 'Probing…'
    : v.latencyMs != null ? fmtMs(v.latencyMs)
      : v.streamError ? `Failed · ${v.streamError}` : '—';
  const details = [
    ['Route', cam.route], ['Location', cam.location || '—'], ['Stream type', v.kind || 'HLS'],
    ['Resolution', v.resolution || (v.checkedAt ? 'Not reported' : '—')],
    ['Video delay', checking ? 'Probing…' : fmtDelay(v.delay) || (v.checkedAt ? 'Not reported' : '—'),
      v.delay ? 'tone-warn' : ''],
    ['Response time', response, v.streamError ? 'tone-bad' : v.key === 'stale' && v.latencyMs > 2000 ? 'tone-warn' : ''],
    ['Last checked', checking ? 'In progress' : v.checkedAt ? ago(v.checkedAt, now) : 'Never'],
  ];
  return (
    <li className={`crow${open ? ' open' : ''}`}>
      <div className="crow-head">
        <button type="button" className="crow-toggle" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
          <span className="chev" aria-hidden="true"><ChevronDown size={16} /></span>
          <span className="crow-name"><strong>{name}</strong><span className="muted"> · {cam.location}</span></span>
        </button>
        <span className="route-tag">{cam.route}</span>
        <span className="crow-status"><StatusLabel k={v.key} /></span>
        {added
          ? <span className="crow-added tone-good"><Check size={14} aria-hidden="true" />Added</span>
          : <button type="button" className="btn btn-sm crow-add" disabled={busy} onClick={onAdd} aria-label={`Add ${name}`}>
              <Plus size={14} aria-hidden="true" />Add</button>}
      </div>
      {open && (
        <div id={panelId} className="crow-panel" role="region" aria-label={`Preview of ${name}`}>
          <Still cam={cam} v={v} stamp={v.checkedAt || 'none'} onRetry={onRefresh} />
          <div className="crow-info">
            <div role="status" aria-live="polite" className="verdict">
              <StatusLabel k={v.key} pill />
              <span className="verdict-why">{v.reason}</span>
            </div>
            <dl className="crow-dl">
              {details.map(([k, val, cls]) => (
                <div key={k}><dt>{k}</dt><dd className={cls || undefined}>{val}</dd></div>
              ))}
            </dl>
            <div className="url-field"><span className="small muted">Stream URL</span><CopyUrl url={cam.stream_url} name={name} /></div>
            {v.key === 'offline' && !added && (
              <p className="warn-note" role="note"><AlertTriangle size={16} aria-hidden="true" />
                This camera isn’t responding right now — add anyway?</p>
            )}
            <div className="btn-row crow-actions">
              <button type="button" className="btn btn-sm" onClick={onRefresh} disabled={checking}>
                <RefreshCw size={14} aria-hidden="true" className={checking ? 'spin' : undefined} />
                {checking ? 'Checking…' : 'Refresh check'}
              </button>
              {added
                ? <span className="added-pill"><Check size={14} aria-hidden="true" />Added to your cameras</span>
                : <button type="button" className="btn btn-sm btn-primary" onClick={onAdd} disabled={busy}>
                    <Plus size={14} aria-hidden="true" />Add camera</button>}
            </div>
          </div>
        </div>
      )}
    </li>
  );
}
