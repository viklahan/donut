import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, RefreshCw, Search, Send } from 'lucide-react';
import { api } from '../api';
import {
  createSupportTicket,
  listSupportTickets,
  resolveSupportTicket,
} from '../firebase';
import { ago, camTitle, dayTime } from '../util';

const CATEGORIES = [
  'Streams and ingestion',
  'Alert thresholds',
  'Edge analyzer hardware',
  'API and authentication',
  'Account and billing',
];

const PRIORITIES = ['Standard', 'High', 'Urgent'];

const FAQ_ITEMS = [
  {
    id: 'offline-stale',
    q: 'Why does a camera show Stale or Offline in the catalog?',
    a: 'Public Caltrans HLS feeds occasionally rotate playlists or drop frames during maintenance. Open the camera row in Cameras and click Refresh check. Offline means the stream returned an HTTP error or timed out; Stale means the feed responded slowly (over 2,000 ms) or the accompanying JPEG still has not updated recently.',
  },
  {
    id: 'hls-delay',
    q: 'Why is an HLS camera delayed by 15–30 seconds while RTSP bench cameras play live?',
    a: 'HLS packages video into discrete segments (typically 6–10 seconds each). Players cannot decode a segment until it finishes writing and usually buffer three segments behind live. Local RTSP cameras relayed over WebRTC bypass segment buffering and display glass-to-glass latency in milliseconds.',
  },
  {
    id: 'rtsp-creds',
    q: 'My RTSP camera returns HTTP/RTSP 401 when probed. How do I authenticate it?',
    a: 'Embed the read-only camera credentials directly in the RTSP URL using the format rtsp://username:password@host:554/stream1. Donut validates connectivity with an RTSP OPTIONS handshake and masks credentials in summary lists.',
  },
  {
    id: 'false-alarms',
    q: 'How do I reduce night-time false alarms from headlights or shadows?',
    a: 'First mark incorrect frames as No, false alarm in the Review queue — this also resolves their linked open alerts. Then open Analyzer settings in the sidebar footer and raise Confidence threshold in 0.05 increments (for example, from 0.35 to 0.45).',
  },
  {
    id: 'rotate-keys',
    q: 'How do I rotate a compromised edge analyzer API key without downtime?',
    a: 'Open the API page, generate a new device-scoped key, deploy it to your Jetson service environment, verify heartbeats are arriving on Overview, and then revoke the previous key inline from the Machine API keys table.',
  },
];

export default function Help({ fbUser, cameras, settings, notify, now }) {
  const [queryText, setQueryText] = useState('');
  const [openFaq, setOpenFaq] = useState(FAQ_ITEMS[0].id);

  const [diag, setDiag] = useState(null);
  const [runningDiag, setRunningDiag] = useState(false);

  const [tickets, setTickets] = useState([]);
  const [loadingTickets, setLoadingTickets] = useState(true);
  const [ticketErr, setTicketErr] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resolvingId, setResolvingId] = useState(null);

  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState(CATEGORIES[0]);
  const [priority, setPriority] = useState(PRIORITIES[0]);
  const [cameraName, setCameraName] = useState('');
  const [details, setDetails] = useState('');
  const [formErr, setFormErr] = useState('');

  const filteredFaqs = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    if (!q) return FAQ_ITEMS;
    return FAQ_ITEMS.filter(
      (item) =>
        item.q.toLowerCase().includes(q) || item.a.toLowerCase().includes(q),
    );
  }, [queryText]);

  const runDiagnostics = useCallback(async () => {
    setRunningDiag(true);
    const started = performance.now();
    try {
      const [health, stats24, cfg] = await Promise.all([
        api('/health'),
        api('/stats?hours=24'),
        api('/settings'),
      ]);
      const latencyMs = Math.round(performance.now() - started);
      setDiag({
        ok: true,
        latencyMs,
        version: health?.version || '1.0',
        checkedAt: new Date().toISOString(),
        activeCameras: stats24?.active_cameras ?? 0,
        totalCameras: stats24?.total_cameras ?? 0,
        openAlerts: stats24?.open_alerts ?? 0,
        analyzerPaused: Boolean(cfg?.paused),
        intervalSec: cfg?.interval_sec ?? 30,
      });
    } catch (err) {
      setDiag({
        ok: false,
        error: err.message || 'Could not reach Donut API',
        checkedAt: new Date().toISOString(),
      });
    } finally {
      setRunningDiag(false);
    }
  }, []);

  const loadTickets = useCallback(async () => {
    if (!fbUser?.uid) {
      setTickets([]);
      setLoadingTickets(false);
      return;
    }
    setLoadingTickets(true);
    setTicketErr('');
    try {
      const list = await listSupportTickets(fbUser.uid);
      setTickets(list);
    } catch (err) {
      setTicketErr('Unable to load your support requests right now.');
    } finally {
      setLoadingTickets(false);
    }
  }, [fbUser?.uid]);

  useEffect(() => {
    runDiagnostics();
  }, [runDiagnostics]);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const s = subject.trim();
    const d = details.trim();
    if (s.length < 3) {
      setFormErr('Enter a short subject (at least 3 characters).');
      return;
    }
    if (d.length < 10) {
      setFormErr('Provide at least 10 characters describing the issue or steps to reproduce.');
      return;
    }
    setFormErr('');
    setSubmitting(true);
    try {
      const created = await createSupportTicket(fbUser, {
        subject: s,
        details: d,
        category,
        priority,
        cameraName,
      });
      if (created) {
        setTickets((prev) => [created, ...prev]);
        setSubject('');
        setDetails('');
        setCameraName('');
        setCategory(CATEGORIES[0]);
        setPriority(PRIORITIES[0]);
        notify(`Support request ${created.ticketCode} submitted.`);
      }
    } catch (err) {
      setFormErr('Could not submit request. Verify your Google account email is verified and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolve = async (ticket) => {
    setResolvingId(ticket.id);
    try {
      await resolveSupportTicket(ticket.id);
      setTickets((prev) =>
        prev.map((t) => (t.id === ticket.id ? { ...t, status: 'Resolved' } : t)),
      );
      notify(`Marked ${ticket.ticketCode} as resolved.`);
    } catch {
      notify('Could not update ticket status.');
    } finally {
      setResolvingId(null);
    }
  };

  const activeCount = cameras.filter((c) => c.is_active).length;

  return (
    <div className="stack">
      <header className="hello">
        <div>
          <span className="hello-date">Help center</span>
          <h1>Troubleshooting, diagnostics, and support</h1>
          <p className="muted">
            Run live connectivity checks, search operational guidance, or log a tracked support request tied to your Google account.
          </p>
        </div>
        <div className="hello-actions">
          <a href="#/docs" className="btn">Read documentation</a>
          <button
            type="button"
            className="btn btn-primary"
            onClick={runDiagnostics}
            disabled={runningDiag}
          >
            <RefreshCw size={15} aria-hidden="true" className={runningDiag ? 'spin' : undefined} />
            {runningDiag ? 'Running checks…' : 'Run diagnostics'}
          </button>
        </div>
      </header>

      <section className="card" aria-labelledby="diag-h">
        <div className="card-head">
          <div>
            <h2 id="diag-h">Live system diagnostics</h2>
            <p className="muted small">
              {diag?.checkedAt
                ? `Measured ${ago(diag.checkedAt, now)} against /api/v1/health, /stats, and /settings.`
                : 'Click Run diagnostics to test API reachability and workspace state.'}
            </p>
          </div>
          {diag && (
            <div className="card-head-end">
              <span className={`state-text ${diag.ok ? 'state-good' : 'state-bad'}`}>
                {diag.ok ? 'API reachable' : 'API unreachable'}
              </span>
            </div>
          )}
        </div>

        {diag && !diag.ok ? (
          <div className="card-pad">
            <p className="form-error" role="alert">{diag.error}</p>
          </div>
        ) : (
          <dl className="diag-grid">
            <div className="diag-cell">
              <dt>API round-trip</dt>
              <dd>{diag ? `${diag.latencyMs} ms` : '—'}</dd>
            </div>
            <div className="diag-cell">
              <dt>Active cameras</dt>
              <dd>
                {diag ? `${diag.activeCameras} of ${diag.totalCameras}` : `${activeCount} of ${cameras.length}`}
              </dd>
            </div>
            <div className="diag-cell">
              <dt>Analyzer loop</dt>
              <dd>
                {diag
                  ? diag.analyzerPaused
                    ? 'Paused'
                    : `Running every ${diag.intervalSec} s`
                  : settings?.paused
                    ? 'Paused'
                    : 'Running'}
              </dd>
            </div>
          </dl>
        )}
      </section>

      <section className="card" aria-labelledby="kb-h">
        <div className="card-head">
          <div>
            <h2 id="kb-h">Troubleshooting knowledge base</h2>
            <p className="muted small">Answers to common stream, threshold, and API key questions.</p>
          </div>
          <div className="search-input card-head-end">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder="Search troubleshooting topics…"
              aria-label="Search troubleshooting topics"
            />
          </div>
        </div>

        {filteredFaqs.length === 0 ? (
          <div className="card-pad muted">
            No troubleshooting entries match &ldquo;{queryText}&rdquo;. Submit a support request below for direct assistance.
          </div>
        ) : (
          <ul className="faq-list">
            {filteredFaqs.map((item) => {
              const isOpen = openFaq === item.id;
              return (
                <li key={item.id} className="faq-item">
                  <button
                    type="button"
                    className="faq-btn"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaq(isOpen ? '' : item.id)}
                  >
                    <span>{item.q}</span>
                    <span className="chev" aria-hidden="true">
                      <ChevronDown size={15} />
                    </span>
                  </button>
                  {isOpen && <div className="faq-body">{item.a}</div>}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <div className="two-col">
        <section className="card" aria-labelledby="new-ticket-h">
          <div className="card-head">
            <div>
              <h2 id="new-ticket-h">Submit a support request</h2>
              <p className="muted small">
                Saved directly to your account in Firestore so you can track resolution across sessions.
              </p>
            </div>
          </div>

          <form className="cam-edit" onSubmit={handleSubmit} noValidate>
            <label className="field field-wide">
              <span>Subject</span>
              <input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Stream timeout on SR-99 at McKinley Ave"
                maxLength={160}
              />
            </label>

            <label className="field">
              <span>Category</span>
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Priority</span>
              <select value={priority} onChange={(e) => setPriority(e.target.value)}>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </label>

            <label className="field field-wide">
              <span>Related camera (optional)</span>
              <select value={cameraName} onChange={(e) => setCameraName(e.target.value)}>
                <option value="">None / general workspace</option>
                {cameras.map((c) => {
                  const title = camTitle(c);
                  return (
                    <option key={c.id} value={title}>
                      {title}
                    </option>
                  );
                })}
              </select>
            </label>

            <label className="field field-wide">
              <span>Details</span>
              <textarea
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                placeholder="Include stream URL protocol, observed error message, and when the issue started…"
                maxLength={4000}
              />
            </label>

            {formErr && <p className="form-error field-wide" role="alert">{formErr}</p>}

            <div className="btn-row">
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                <Send size={15} aria-hidden="true" />
                {submitting ? 'Submitting…' : 'Submit request'}
              </button>
            </div>
          </form>
        </section>

        <section className="card" aria-labelledby="tickets-h">
          <div className="card-head">
            <div>
              <h2 id="tickets-h">Your support requests</h2>
              <p className="muted small">Visible only to {fbUser?.email || 'your account'}.</p>
            </div>
            <div className="card-head-end">
              <button type="button" className="btn btn-xs" onClick={loadTickets} disabled={loadingTickets}>
                <RefreshCw size={13} aria-hidden="true" className={loadingTickets ? 'spin' : undefined} />
                Refresh
              </button>
            </div>
          </div>

          {ticketErr && (
            <div className="card-pad">
              <p className="form-error" role="alert">{ticketErr}</p>
            </div>
          )}

          {loadingTickets ? (
            <div className="card-pad muted">Loading your requests…</div>
          ) : tickets.length === 0 ? (
            <div className="card-pad muted">
              You have no open or past support requests yet. Use the form to log an issue.
            </div>
          ) : (
            <ul className="ticket-list">
              {tickets.map((t) => {
                const isOpen = t.status === 'Open';
                return (
                  <li key={t.id} className="ticket-row">
                    <div className="alert-text">
                      <div className="alert-top">
                        <code>{t.ticketCode}</code>
                        <strong>{t.subject}</strong>
                      </div>
                      <p className="alert-msg">{t.details}</p>
                      <div className="meta-inline">
                        <span className={`state-text ${isOpen ? 'state-warn' : 'state-good'}`}>
                          {t.status}
                        </span>
                        <span>{t.category}</span>
                        <span>Priority: {t.priority}</span>
                        {t.cameraName && <span>Camera: {t.cameraName}</span>}
                        <span>{dayTime(t.createdAt)}</span>
                      </div>
                    </div>
                    {isOpen && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        disabled={resolvingId === t.id}
                        onClick={() => handleResolve(t)}
                      >
                        <Check size={13} aria-hidden="true" />
                        {resolvingId === t.id ? 'Updating…' : 'Mark resolved'}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
