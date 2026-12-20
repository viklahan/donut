import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, KeyRound, Play, Plus, Trash2 } from 'lucide-react';
import { api } from '../api';
import { ago, dayTime } from '../util';

const ENDPOINTS = [
  {
    id: 'health',
    method: 'GET',
    path: '/health',
    auth: 'Public',
    summary: 'Liveness probe returning service status, build version, and UTC timestamp.',
    tryable: true,
    body: null,
  },
  {
    id: 'auth-me',
    method: 'GET',
    path: '/auth/me',
    auth: 'Session or API key',
    summary: 'Returns the authenticated principal (Google user session or scoped API key).',
    tryable: true,
    body: null,
  },
  {
    id: 'cameras-list',
    method: 'GET',
    path: '/cameras',
    auth: 'Session or API key',
    summary: 'Lists registered cameras with active status, last heartbeat, and latest detection summary.',
    tryable: true,
    body: null,
  },
  {
    id: 'cameras-probe',
    method: 'POST',
    path: '/cameras/probe',
    auth: 'Session or API key',
    summary: 'Probes an HLS, RTSP, or HTTP stream URL and optional thumbnail for reachability and segment delay.',
    tryable: true,
    body: {
      stream_url: 'https://wzmedia.dot.ca.gov/D6/C025_SR99_McKinley.stream/playlist.m3u8',
      refresh: false,
    },
  },
  {
    id: 'detections-list',
    method: 'GET',
    path: '/detections?hours=24&limit=5',
    auth: 'Session or API key',
    summary: 'Paginated detection history with vehicle counts, bounding labels, alert level, and review verdicts.',
    tryable: true,
    body: null,
  },
  {
    id: 'detections-ingest',
    method: 'POST',
    path: '/detections',
    auth: 'Device or Admin API key',
    summary: 'Edge analyzer ingestion endpoint. Records frame telemetry, applies congestion thresholds, and deduplicates open alerts.',
    tryable: false,
    body: {
      camera_id: '<camera_uuid>',
      alert_level: 'yellow',
      vehicle_count: 26,
      objects: ['white car', 'silver suv', 'white truck'],
      anomalies: [],
      reasoning: '26 vehicles (heavy traffic) | 22 car, 4 truck',
      processing_time_ms: 19,
    },
  },
  {
    id: 'alerts-list',
    method: 'GET',
    path: '/alerts?hours=24&limit=10',
    auth: 'Session or API key',
    summary: 'Lists open and resolved traffic incidents within the requested lookback window.',
    tryable: true,
    body: null,
  },
  {
    id: 'settings-get',
    method: 'GET',
    path: '/settings',
    auth: 'Session or API key',
    summary: 'Returns analyzer interval, confidence threshold, heavy traffic and jam vehicle thresholds, and pause state.',
    tryable: true,
    body: null,
  },
  {
    id: 'stats-summary',
    method: 'GET',
    path: '/stats?hours=24',
    auth: 'Session or API key',
    summary: 'Aggregated fleet metrics: total and active cameras, open alerts, detections in window, and peak vehicles.',
    tryable: true,
    body: null,
  },
  {
    id: 'stats-series',
    method: 'GET',
    path: '/stats/series?hours=24&bucket_min=60',
    auth: 'Session or API key',
    summary: 'Time-bucketed average and peak vehicle counts plus alert counts for charting and warehouse sync.',
    tryable: true,
    body: null,
  },
  {
    id: 'keys-list',
    method: 'GET',
    path: '/keys',
    auth: 'Session or Admin API key',
    summary: 'Lists issued machine API keys with role scope, prefix, creation date, and last-used timestamp.',
    tryable: true,
    body: null,
  },
];

function buildSnippet(endpoint, lang, origin) {
  const fullUrl = `${origin}/api/v1${endpoint.path}`;
  const isPost = endpoint.method === 'POST';
  const payload = endpoint.body ? JSON.stringify(endpoint.body, null, 2) : null;

  if (lang === 'curl') {
    const lines = [
      `curl -X ${endpoint.method} "${fullUrl}" \\`,
      endpoint.auth === 'Public'
        ? '  -H "Accept: application/json"'
        : '  -H "X-API-Key: $DONUT_API_KEY" \\',
    ];
    if (endpoint.auth !== 'Public') {
      lines.push(isPost ? '  -H "Content-Type: application/json" \\' : '  -H "Accept: application/json"');
    }
    if (isPost && payload) {
      lines.push(`  -d '${JSON.stringify(endpoint.body)}'`);
    }
    return lines.join('\n');
  }

  if (lang === 'js') {
    const headers = endpoint.auth === 'Public'
      ? '{ Accept: "application/json" }'
      : isPost
        ? '{ "X-API-Key": process.env.DONUT_API_KEY, "Content-Type": "application/json" }'
        : '{ "X-API-Key": process.env.DONUT_API_KEY }';
    return [
      `const res = await fetch("${fullUrl}", {`,
      `  method: "${endpoint.method}",`,
      `  headers: ${headers},`,
      ...(isPost && payload ? [`  body: JSON.stringify(${payload}),`] : []),
      '});',
      'if (!res.ok) throw new Error(`HTTP ${res.status}`);',
      'const data = await res.json();',
      'console.log(data);',
    ].join('\n');
  }

  // Python
  const pyHeaders = endpoint.auth === 'Public'
    ? '{"Accept": "application/json"}'
    : '{"X-API-Key": os.environ["DONUT_API_KEY"]}';
  return [
    'import os, requests',
    '',
    `resp = requests.${endpoint.method.toLowerCase()}(`,
    `    "${fullUrl}",`,
    `    headers=${pyHeaders},`,
    ...(isPost && payload ? [`    json=${payload},`] : []),
    '    timeout=10,',
    ')',
    'resp.raise_for_status()',
    'print(resp.json())',
  ].join('\n');
}

function CopyButton({ text, label = 'Copy' }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const t = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(t);
  }, [copied]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <button type="button" className="btn btn-xs" onClick={handleCopy}>
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      {copied ? 'Copied' : label}
    </button>
  );
}

export default function ApiConsole({ run, notify, now }) {
  const [keys, setKeys] = useState([]);
  const [loadingKeys, setLoadingKeys] = useState(true);
  const [creating, setCreating] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [keyRole, setKeyRole] = useState('device');
  const [formErr, setFormErr] = useState('');
  const [freshKey, setFreshKey] = useState(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState(null);

  const [selectedId, setSelectedId] = useState(ENDPOINTS[0].id);
  const [lang, setLang] = useState('curl');
  const [running, setRunning] = useState(false);
  const [probeResp, setProbeResp] = useState(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://donut.example.com';
  const baseUrl = `${origin}/api/v1`;

  const loadKeys = useCallback(async () => {
    const list = await run(() => api('/keys'));
    if (list) setKeys(list);
    setLoadingKeys(false);
  }, [run]);

  useEffect(() => {
    loadKeys();
  }, [loadKeys]);

  const selected = useMemo(
    () => ENDPOINTS.find((e) => e.id === selectedId) || ENDPOINTS[0],
    [selectedId],
  );

  const snippet = useMemo(() => buildSnippet(selected, lang, origin), [selected, lang, origin]);

  const handleCreateKey = async (e) => {
    e.preventDefault();
    const clean = keyName.trim();
    if (clean.length < 2) {
      setFormErr('Enter a descriptive key name (at least 2 characters).');
      return;
    }
    setFormErr('');
    setCreating(true);
    const created = await run(() =>
      api('/keys', { method: 'POST', body: { name: clean, role: keyRole } }),
    );
    setCreating(false);
    if (created) {
      setFreshKey(created);
      setKeys((prev) => [
        {
          id: created.id,
          name: created.name,
          prefix: created.prefix,
          role: created.role,
          created_at: created.created_at,
          last_used_at: created.last_used_at,
        },
        ...prev,
      ]);
      setKeyName('');
      setKeyRole('device');
      setShowCreate(false);
      notify(`Created ${created.role} API key "${created.name}".`);
    }
  };

  const handleRevoke = async (k) => {
    const ok = await run(() => api(`/keys/${k.id}`, { method: 'DELETE' }));
    if (ok !== undefined) {
      setKeys((prev) => prev.filter((item) => item.id !== k.id));
      if (freshKey?.id === k.id) setFreshKey(null);
      setConfirmRevokeId(null);
      notify(`Revoked API key "${k.name}".`);
    }
  };

  const sendLiveRequest = async () => {
    setRunning(true);
    const started = performance.now();
    try {
      const data = await api(selected.path, {
        method: selected.method,
        body: selected.body || undefined,
      });
      const elapsed = Math.round(performance.now() - started);
      setProbeResp({
        ok: true,
        status: 200,
        elapsed,
        body: JSON.stringify(data, null, 2),
      });
    } catch (err) {
      const elapsed = Math.round(performance.now() - started);
      setProbeResp({
        ok: false,
        status: err.status || 500,
        elapsed,
        body: JSON.stringify({ detail: err.message || 'Request failed' }, null, 2),
      });
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="stack">
      <header className="hello">
        <div>
          <span className="hello-date">REST API v1</span>
          <h1>API keys and live explorer</h1>
          <p className="muted">
            Provision scoped machine credentials for edge analyzers and test live REST v1 endpoints against this workspace.
          </p>
        </div>
        <div className="hello-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => { setShowCreate((v) => !v); setFormErr(''); }}
          >
            <Plus size={16} aria-hidden="true" />
            {showCreate ? 'Close form' : 'Create API key'}
          </button>
        </div>
      </header>

      <section className="card" aria-labelledby="keys-h">
        <div className="card-head">
          <div>
            <h2 id="keys-h">Machine API keys</h2>
            <p className="muted small">
              Send credentials via the <code>X-API-Key</code> header. Keys are stored as SHA-256 hashes and shown once on creation.
            </p>
          </div>
          <div className="card-head-end">
            <CopyButton text={baseUrl} label="Copy base URL" />
          </div>
        </div>

        {freshKey && (
          <div className="card-pad">
            <div className="key-reveal" role="status" aria-live="polite">
              <strong>Save this secret now — it will not be displayed again</strong>
              <p className="small muted">
                Key &ldquo;{freshKey.name}&rdquo; ({freshKey.role} scope) is active immediately.
              </p>
              <div className="url-box">
                <code>{freshKey.secret}</code>
                <CopyButton text={freshKey.secret} label="Copy secret" />
              </div>
              <div>
                <button type="button" className="link-btn" onClick={() => setFreshKey(null)}>
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        )}

        {showCreate && (
          <form className="cam-edit" onSubmit={handleCreateKey} noValidate>
            <label className="field">
              <span>Key name</span>
              <input
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
                placeholder="edge-jetson-corridor-west"
                maxLength={80}
                autoFocus
              />
            </label>
            <label className="field">
              <span>Role scope</span>
              <select value={keyRole} onChange={(e) => setKeyRole(e.target.value)}>
                <option value="device">Device (ingest detections and heartbeats)</option>
                <option value="admin">Admin (full camera, alert, and key management)</option>
              </select>
            </label>
            {formErr && <p className="form-error field-wide" role="alert">{formErr}</p>}
            <div className="btn-row">
              <button type="submit" className="btn btn-primary" disabled={creating}>
                <KeyRound size={15} aria-hidden="true" />
                {creating ? 'Generating…' : 'Generate key'}
              </button>
              <button type="button" className="btn" onClick={() => setShowCreate(false)}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {loadingKeys ? (
          <div className="card-pad muted">Loading API keys…</div>
        ) : keys.length === 0 ? (
          <div className="card-pad muted">
            No machine API keys issued yet. Create a device key to connect an edge analyzer node.
          </div>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Prefix</th>
                  <th>Scope</th>
                  <th>Created</th>
                  <th>Last used</th>
                  <th className="num">Action</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => {
                  const confirming = confirmRevokeId === k.id;
                  return (
                    <tr key={k.id}>
                      <td><strong>{k.name}</strong></td>
                      <td><code>{k.prefix}…</code></td>
                      <td>
                        <span className={`state-text ${k.role === 'admin' ? 'state-warn' : 'state-good'}`}>
                          {k.role === 'admin' ? 'Admin' : 'Device'}
                        </span>
                      </td>
                      <td className="muted">{dayTime(k.created_at)}</td>
                      <td className="muted">{k.last_used_at ? ago(k.last_used_at, now) : 'Never'}</td>
                      <td className="num">
                        {confirming ? (
                          <span className="btn-row btn-row-end">
                            <button
                              type="button"
                              className="btn btn-xs btn-danger"
                              onClick={() => handleRevoke(k)}
                            >
                              Confirm revoke
                            </button>
                            <button
                              type="button"
                              className="btn btn-xs"
                              onClick={() => setConfirmRevokeId(null)}
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-xs btn-danger"
                            onClick={() => setConfirmRevokeId(k.id)}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="two-col">
        <section className="card" aria-labelledby="ref-h">
          <div className="card-head">
            <div>
              <h2 id="ref-h">REST v1 reference</h2>
              <p className="muted small">Base URL: <code>{baseUrl}</code></p>
            </div>
          </div>

          <ul className="endpoint-list">
            {ENDPOINTS.map((ep) => {
              const isSelected = ep.id === selected.id;
              return (
                <li key={ep.id} className={`endpoint-row${isSelected ? ' selected' : ''}`}>
                  <span className={`http-method method-${ep.method.toLowerCase()}`}>{ep.method}</span>
                  <div>
                    <div className="endpoint-path">{ep.path}</div>
                    <div className="endpoint-desc">{ep.summary}</div>
                  </div>
                  <button
                    type="button"
                    className={isSelected ? 'btn btn-xs btn-primary' : 'btn btn-xs'}
                    onClick={() => {
                      setSelectedId(ep.id);
                      setProbeResp(null);
                    }}
                  >
                    {isSelected ? 'Selected' : 'Inspect'}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="card" aria-labelledby="explorer-h">
          <div className="card-head">
            <div>
              <h2 id="explorer-h">Live explorer</h2>
              <p className="muted small">
                <span className={`http-method method-${selected.method.toLowerCase()}`}>
                  {selected.method}
                </span>{' '}
                <code>/api/v1{selected.path}</code>
              </p>
            </div>
          </div>

          <div className="card-pad stack-sm">
            <p className="muted small">{selected.summary}</p>
            <div className="meta-inline">
              <span>Authentication: <strong>{selected.auth}</strong></span>
              <span>Format: <strong>JSON</strong></span>
            </div>

            {selected.tryable ? (
              <div className="btn-row">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={sendLiveRequest}
                  disabled={running}
                >
                  <Play size={14} aria-hidden="true" />
                  {running ? 'Sending…' : 'Send request'}
                </button>
              </div>
            ) : (
              <p className="small muted">
                This write endpoint requires a real camera UUID and detection payload. Copy the snippet below to run it from your edge device or terminal.
              </p>
            )}

            {probeResp && (
              <div className="code-block">
                <div className="code-head">
                  <span className={`state-text ${probeResp.ok ? 'state-good' : 'state-bad'}`}>
                    HTTP {probeResp.status} ({probeResp.elapsed} ms)
                  </span>
                  <CopyButton text={probeResp.body} label="Copy JSON" />
                </div>
                <pre>{probeResp.body}</pre>
              </div>
            )}

            <div className="filters">
              <div className="seg" role="tablist" aria-label="Snippet language">
                {[
                  ['curl', 'cURL'],
                  ['js', 'JavaScript'],
                  ['py', 'Python'],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={lang === id}
                    className={lang === id ? 'on' : ''}
                    onClick={() => setLang(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="code-block">
              <div className="code-head">
                <span>Request example</span>
                <CopyButton text={snippet} label="Copy snippet" />
              </div>
              <pre>{snippet}</pre>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
