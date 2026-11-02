import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal, LogOut } from 'lucide-react';
import './App.css';
import { api, AuthError } from './api';
import Login from './Login';
import { initials } from './util';
import Overview from './views/Overview';
import Wall from './views/Wall';
import Alerts from './views/Alerts';
import Review from './views/Review';
import Cameras from './views/Cameras';
import SettingsPanel from './components/SettingsPanel';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'wall', label: 'Live wall' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'review', label: 'Review' },
  { id: 'cameras', label: 'Cameras' },
];

export default function App() {
  const [me, setMe] = useState(undefined); // undefined = checking, null = signed out
  useEffect(() => { api('/auth/me').then(setMe).catch(() => setMe(null)); }, []);
  if (me === undefined) return <div className="boot" aria-busy="true">Loading…</div>;
  if (!me) return <Login onLogin={setMe} />;
  return <Shell me={me} onSignedOut={() => setMe(null)} />;
}

function useHashRoute() {
  const read = () => {
    const id = window.location.hash.replace(/^#\/?/, '').split('?')[0];
    return TABS.some(t => t.id === id) ? id : 'overview';
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

function Shell({ me, onSignedOut }) {
  const route = useHashRoute();
  const [cameras, setCameras] = useState([]);
  const [stats, setStats] = useState(null);
  const [settings, setSettings] = useState(null);
  const [reviewTotal, setReviewTotal] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [panelOpen, setPanelOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const toastTimer = useRef();

  const notify = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);

  const handle = useCallback((e) => {
    if (e instanceof AuthError) onSignedOut();
    else { console.error(e); notify(e.message || 'Something went wrong'); }
  }, [onSignedOut, notify]);

  /** Run an action; errors become a toast. Returns the result or undefined. */
  const run = useCallback(async (fn) => {
    try { return await fn(); } catch (e) { handle(e); return undefined; }
  }, [handle]);

  const refresh = useCallback(async () => {
    try {
      const [c, s, cfg, rv] = await Promise.all([
        api('/cameras'), api('/stats?hours=24'), api('/settings'),
        api('/detections?flagged=true&reviewed=false&hours=24&limit=1'),
      ]);
      setCameras(c); setStats(s); setSettings(cfg); setReviewTotal(rv.total);
      setError(''); setNow(Date.now());
    } catch (e) {
      if (e instanceof AuthError) onSignedOut();
      else setError('Can’t reach the Donut API. Retrying…');
    } finally { setLoaded(true); }
  }, [onSignedOut]);

  useEffect(() => {
    refresh();
    const poll = setInterval(refresh, 10000);
    const tick = setInterval(() => setNow(Date.now()), 5000);
    return () => { clearInterval(poll); clearInterval(tick); };
  }, [refresh]);

  const signOut = async () => {
    try { await api('/auth/logout', { method: 'POST' }); } catch { /* signed out either way */ }
    onSignedOut();
  };

  const triggerNow = useCallback(async () => {
    const s = await run(() => api('/settings/trigger', { method: 'POST' }));
    if (s) { setSettings(s); notify('Analyzing all cameras now. New frames appear in a few seconds.'); setTimeout(refresh, 6000); }
  }, [run, notify, refresh]);

  const ctx = useMemo(() => ({
    me, cameras, stats, settings, reviewTotal, now, refresh, run, notify, triggerNow, setSettings,
  }), [me, cameras, stats, settings, reviewTotal, now, refresh, run, notify, triggerNow]);

  const badge = { alerts: stats?.open_alerts, review: reviewTotal };
  const View = { overview: Overview, wall: Wall, alerts: Alerts, review: Review, cameras: Cameras }[route];

  return (
    <div className={`shell ${route === 'wall' ? 'shell-dark' : ''}`}>
      <a href="#main" className="skip">Skip to content</a>
      <header className="topbar">
        <div className="topbar-in">
          <a href="#/overview" className="brand" aria-label="Donut home">
            <svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true">
              <circle cx="14" cy="14" r="10" fill="none" stroke="currentColor" strokeWidth="7" />
            </svg>
            <span>Donut</span>
          </a>
          <nav aria-label="Main" className="tabs">
            {TABS.map(t => (
              <a key={t.id} href={`#/${t.id}`} className={`tab ${route === t.id ? 'on' : ''}`}
                 aria-current={route === t.id ? 'page' : undefined}>
                {t.label}
                {badge[t.id] > 0 && <span className="tab-badge">{badge[t.id] > 999 ? '999+' : badge[t.id]}</span>}
              </a>
            ))}
          </nav>
          <div className="topbar-end">
            {settings && (
              <span className="run-state">
                <span className={`dot ${settings.paused ? 'dot-idle' : 'dot-good'}`} />
                {settings.paused ? 'Analyzer paused' : `Analyzing every ${settings.interval_sec} s`}
              </span>
            )}
            <button className="icon-btn" aria-label="Analyzer settings" aria-expanded={panelOpen}
                    onClick={() => setPanelOpen(o => !o)}>
              <SlidersHorizontal size={18} aria-hidden="true" />
            </button>
            <div className="menu-wrap">
              <button className="avatar" aria-label={`Account: ${me.name}`} aria-expanded={menuOpen}
                      onClick={() => setMenuOpen(o => !o)}>{initials(me.name)}</button>
              {menuOpen && (
                <div className="menu" role="menu" onMouseLeave={() => setMenuOpen(false)}>
                  <div className="menu-who">Signed in as<strong>{me.name}</strong></div>
                  <button role="menuitem" className="menu-item" onClick={signOut}>
                    <LogOut size={16} aria-hidden="true" /> Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {error && <div className="banner" role="status">{error}</div>}

      <main id="main" className={route === 'wall' ? 'page page-wide' : 'page'}>
        {!loaded ? <div className="boot">Loading…</div> : <View {...ctx} />}
      </main>

      {panelOpen && settings && (
        <SettingsPanel settings={settings} onClose={() => setPanelOpen(false)}
                       onSaved={setSettings} run={run} notify={notify} triggerNow={triggerNow} />
      )}
      <div className={`toast ${toast ? 'show' : ''}`} role="status" aria-live="polite">{toast}</div>
    </div>
  );
}
