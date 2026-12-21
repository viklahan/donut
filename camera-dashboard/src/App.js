import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Camera,
  CheckSquare,
  Code2,
  Grid,
  HelpCircle,
  LogOut,
  Menu,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import './App.css';
import { api, AuthError } from './api';
import { signOutGoogle, subscribeAuth, syncUserProfile } from './firebase';
import ErrorBoundary from './components/ErrorBoundary';
import Login from './Login';
import { camRoute, initials, runStateLabel } from './util';
import RouteShield from './components/RouteShield';
import DonutOpticLogo from './components/DonutOpticLogo';
import Overview from './views/Overview';
import Wall from './views/Wall';
import Alerts from './views/Alerts';
import Review from './views/Review';
import Cameras from './views/Cameras';
import ApiConsole from './views/ApiConsole';
import Docs from './views/Docs';
import Help from './views/Help';
import SettingsPanel from './components/SettingsPanel';

const NAV_GROUPS = [
  {
    label: 'Operations',
    items: [
      { id: 'overview', label: 'Overview', icon: Activity },
      { id: 'wall', label: 'Live wall', icon: Grid },
      { id: 'alerts', label: 'Alerts', icon: AlertTriangle },
      { id: 'review', label: 'Review', icon: CheckSquare },
      { id: 'cameras', label: 'Cameras', icon: Camera },
    ],
  },
  {
    label: 'Platform',
    items: [
      { id: 'api', label: 'API', icon: Code2 },
      { id: 'docs', label: 'Docs', icon: BookOpen },
      { id: 'help', label: 'Help', icon: HelpCircle },
    ],
  },
];

const ALL_TABS = NAV_GROUPS.flatMap((g) => g.items);

export default function App() {
  return (
    <ErrorBoundary>
      <AuthGate />
    </ErrorBoundary>
  );
}

function AuthGate() {
  const [authReady, setAuthReady] = useState(false);
  const [fbUser, setFbUser] = useState(null);
  const [me, setMe] = useState(null);
  const [authNotice, setAuthNotice] = useState('');

  const establishSession = useCallback(async (user) => {
    if (!user) {
      setFbUser(null);
      setMe(null);
      return;
    }
    setFbUser(user);
    const identity = {
      kind: 'user',
      id: user.uid,
      name: user.email || user.displayName || 'Operator',
      displayName: user.displayName || user.email || 'Operator',
      photoURL: user.photoURL || '',
    };
    setMe(identity);
    try {
      await api('/auth/firebase', {
        method: 'POST',
        body: {
          uid: user.uid,
          email: user.email,
          displayName: user.displayName || user.email,
        },
      });
    } catch {
      // Bearer token remains attached on subsequent API requests
    }
    syncUserProfile(user);
  }, []);

  useEffect(() => {
    const unsub = subscribeAuth(async (user) => {
      if (user) {
        await establishSession(user);
      } else {
        setFbUser(null);
        setMe(null);
      }
      setAuthReady(true);
    });
    return unsub;
  }, [establishSession]);

  const handleSignedOut = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      // sign out proceeds regardless
    }
    try {
      await signOutGoogle();
    } catch {
      // ignore
    }
    setFbUser(null);
    setMe(null);
    setAuthNotice('');
  }, []);

  if (!authReady) {
    return <div className="boot" aria-busy="true">Checking session…</div>;
  }

  if (!me || !fbUser) {
    return <Login onSignedIn={establishSession} notice={authNotice} />;
  }

  return <Shell me={me} fbUser={fbUser} onSignedOut={handleSignedOut} />;
}

function useHashRoute() {
  const read = () => {
    const id = window.location.hash.replace(/^#\/?/, '').split('?')[0];
    return ALL_TABS.some((t) => t.id === id) ? id : 'overview';
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

function Shell({ me, fbUser, onSignedOut }) {
  const route = useHashRoute();
  const [cameras, setCameras] = useState([]);
  const [stats, setStats] = useState(null);
  const [settings, setSettings] = useState(null);
  const [reviewTotal, setReviewTotal] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [panelOpen, setPanelOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [routeFilter, setRouteFilter] = useState('');
  const [now, setNow] = useState(Date.now());
  const toastTimer = useRef();

  const notify = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 4000);
  }, []);

  const handle = useCallback((e) => {
    if (e instanceof AuthError) onSignedOut();
    else {
      console.error(e);
      notify(e.message || 'Something went wrong');
    }
  }, [onSignedOut, notify]);

  const run = useCallback(async (fn) => {
    try {
      return await fn();
    } catch (e) {
      handle(e);
      return undefined;
    }
  }, [handle]);

  const refresh = useCallback(async () => {
    try {
      const [c, s, cfg, rv] = await Promise.all([
        api('/cameras'),
        api('/stats?hours=24'),
        api('/settings'),
        api('/detections?flagged=true&reviewed=false&hours=24&limit=1'),
      ]);
      setCameras(c);
      setStats(s);
      setSettings(cfg);
      setReviewTotal(rv.total);
      setError('');
      setNow(Date.now());
    } catch (e) {
      if (e instanceof AuthError) onSignedOut();
      else setError('Could not reach the Donut API. Retrying automatically.');
    } finally {
      setLoaded(true);
    }
  }, [onSignedOut]);

  useEffect(() => {
    refresh();
    const poll = setInterval(refresh, 10000);
    const tick = setInterval(() => setNow(Date.now()), 5000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [refresh]);

  useEffect(() => {
    setNavOpen(false);
  }, [route]);

  const triggerNow = useCallback(async () => {
    const s = await run(() => api('/settings/trigger', { method: 'POST' }));
    if (s) {
      setSettings(s);
      notify('Analyzing all active cameras now. Fresh frames will appear shortly.');
      setTimeout(refresh, 3000);
    }
  }, [run, notify, refresh]);

  const uniqueRoutes = useMemo(() => {
    const map = new Map();
    cameras.forEach((c) => {
      const r = camRoute(c);
      if (r && !map.has(r.code)) map.set(r.code, r);
    });
    return [...map.values()].slice(0, 4);
  }, [cameras]);

  const ctx = useMemo(() => ({
    me,
    fbUser,
    cameras,
    stats,
    settings,
    reviewTotal,
    now,
    refresh,
    run,
    notify,
    triggerNow,
    setSettings,
    routeFilter,
    setRouteFilter,
  }), [me, fbUser, cameras, stats, settings, reviewTotal, now, refresh, run, notify, triggerNow, routeFilter]);

  const counts = { alerts: stats?.open_alerts || 0, review: reviewTotal || 0 };
  const View = {
    overview: Overview,
    wall: Wall,
    alerts: Alerts,
    review: Review,
    cameras: Cameras,
    api: ApiConsole,
    docs: Docs,
    help: Help,
  }[route];

  const currentTab = ALL_TABS.find((t) => t.id === route) || ALL_TABS[0];
  const currentGroup = NAV_GROUPS.find((g) => g.items.some((i) => i.id === route)) || NAV_GROUPS[0];

  return (
    <div className="workspace">
      <a href="#main" className="skip">Skip to content</a>

      {navOpen && (
        <div
          className="nav-scrim"
          aria-hidden="true"
          onClick={() => setNavOpen(false)}
        />
      )}

      <aside className={`sidebar${navOpen ? ' open' : ''}`} aria-label="Workspace navigation">
        <div className="sidebar-head">
          <a href="#/overview" className="brand" aria-label="Donut home">
            <DonutOpticLogo size={28} />
            <span>Donut</span>
          </a>
          <button
            type="button"
            className="icon-btn nav-close"
            aria-label="Close navigation"
            onClick={() => setNavOpen(false)}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Primary">
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="nav-group">
              <span className="nav-group-label">{group.label}</span>
              <ul className="nav-list">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = route === item.id;
                  const n = counts[item.id];
                  return (
                    <li key={item.id}>
                      <a
                        href={`#/${item.id}`}
                        className={`nav-link${active ? ' on' : ''}`}
                        aria-current={active ? 'page' : undefined}
                      >
                        <Icon size={16} aria-hidden="true" />
                        <span>{item.label}</span>
                        {n > 0 && (
                          <span className="nav-count">{n > 999 ? '999+' : n}</span>
                        )}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          {settings && (
            <button
              type="button"
              className="sidebar-util"
              aria-expanded={panelOpen}
              onClick={() => setPanelOpen((o) => !o)}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              <span className="sidebar-util-text">
                <span>Analyzer settings</span>
                <span className="muted small">{runStateLabel(settings, cameras)}</span>
              </span>
            </button>
          )}

          <div className="account-box">
            {me.photoURL ? (
              <img
                src={me.photoURL}
                alt=""
                className="account-avatar"
                referrerPolicy="no-referrer"
              />
            ) : (
              <span className="account-avatar account-initials" aria-hidden="true">
                {initials(me.displayName || me.name)}
              </span>
            )}
            <div className="account-meta">
              <strong title={me.displayName}>{me.displayName || me.name}</strong>
              <span className="muted small" title={me.name}>{me.name}</span>
            </div>
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              aria-label="Sign out"
              title="Sign out"
              onClick={onSignedOut}
            >
              <LogOut size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>

      <div className="workspace-main">
        <header className="topbar">
          <div className="topbar-in">
            <div className="topbar-left">
              <button
                type="button"
                className="icon-btn nav-open"
                aria-label="Open navigation"
                aria-expanded={navOpen}
                onClick={() => setNavOpen(true)}
              >
                <Menu size={18} aria-hidden="true" />
              </button>
              <nav className="breadcrumb" aria-label="Breadcrumb">
                <span className="muted">{currentGroup.label}</span>
                <span className="crumb-sep" aria-hidden="true">/</span>
                <span className="crumb-current">{currentTab.label}</span>
              </nav>
            </div>

            <div className="topbar-end">
              {uniqueRoutes.length > 0 && (
                <div className="shield-bar" role="group" aria-label="Filter by highway corridor">
                  {uniqueRoutes.map((rt) => {
                    const active = routeFilter === rt.code;
                    return (
                      <button
                        key={rt.code}
                        type="button"
                        className={`shield-btn${active ? ' on' : ''}`}
                        aria-pressed={active}
                        title={active ? `Clear ${rt.code} filter` : `Focus ${rt.code} corridor`}
                        onClick={() => {
                          setRouteFilter(active ? '' : rt.code);
                          if (route !== 'overview') window.location.hash = '#/overview';
                        }}
                      >
                        <RouteShield route={rt} size="md" />
                      </button>
                    );
                  })}
                </div>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={triggerNow}
                disabled={settings?.paused}
              >
                Analyze now
              </button>
            </div>
          </div>
        </header>

        {error && <div className="banner" role="status">{error}</div>}

        <main id="main" className={route === 'wall' ? 'page page-wide' : 'page'}>
          {!loaded ? <div className="boot">Loading workspace…</div> : <View {...ctx} />}
        </main>
      </div>

      {panelOpen && settings && (
        <SettingsPanel
          settings={settings}
          onClose={() => setPanelOpen(false)}
          onSaved={setSettings}
          run={run}
          notify={notify}
          triggerNow={triggerNow}
        />
      )}

      <div className={`toast${toast ? ' show' : ''}`} role="status" aria-live="polite">
        {toast}
      </div>
    </div>
  );
}
