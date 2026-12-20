import React, { useState } from 'react';
import { ShieldCheck, Radio, Layers, KeyRound } from 'lucide-react';
import { signInWithGoogle } from './firebase';

export default function Login({ onSignedIn, notice }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleGoogleSignIn = async () => {
    setBusy(true);
    setError('');
    try {
      const user = await signInWithGoogle();
      if (user && onSignedIn) {
        await onSignedIn(user);
      }
    } catch (err) {
      if (err?.code === 'auth/popup-closed-by-user') {
        setError('Sign-in was cancelled. Try again when you are ready.');
      } else if (err?.code === 'auth/popup-blocked') {
        setError('Your browser blocked the sign-in pop-up. Allow pop-ups for this site and try again.');
      } else {
        setError(err?.message || 'Could not sign in with Google.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-grid">
        <section className="auth-hero" aria-labelledby="auth-heading">
          <div className="brand brand-lg">
            <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
              <circle cx="14" cy="14" r="9.5" fill="none" stroke="currentColor" strokeWidth="6" />
            </svg>
            <span>Donut</span>
          </div>
          <h1 id="auth-heading">Traffic camera analytics built for live operations</h1>
          <p className="auth-lede">
            Monitor HLS and RTSP camera fleets, inspect real-time vehicle counts, triage deduplicated alerts,
            and review flagged detections from one workspace.
          </p>

          <dl className="auth-specs">
            <div className="auth-spec">
              <dt><Radio size={16} aria-hidden="true" /> Stream liveness probing</dt>
              <dd>Verify HLS playlists, segment delay, and snapshot freshness before cameras go live.</dd>
            </div>
            <div className="auth-spec">
              <dt><Layers size={16} aria-hidden="true" /> Human-in-the-loop review</dt>
              <dd>Confirm, reject, or relabel flagged frames to build site-specific training sets.</dd>
            </div>
            <div className="auth-spec">
              <dt><KeyRound size={16} aria-hidden="true" /> Scoped REST API</dt>
              <dd>Separate device and admin API keys for Jetson edge nodes and automation pipelines.</dd>
            </div>
            <div className="auth-spec">
              <dt><ShieldCheck size={16} aria-hidden="true" /> Google account sign-in</dt>
              <dd>Authenticate operators with Google Identity without sharing static passwords.</dd>
            </div>
          </dl>
        </section>

        <section className="auth-panel" aria-labelledby="signin-heading">
          <div className="auth-card">
            <div className="auth-card-head">
              <h2 id="signin-heading">Sign in to Donut</h2>
              <p className="muted">
                Use your Google account to access cameras, live feeds, alerts, API keys, and documentation.
              </p>
            </div>

            {(error || notice) && (
              <div className="form-error" role="alert">{error || notice}</div>
            )}

            <button
              type="button"
              className="gsi-btn"
              onClick={handleGoogleSignIn}
              disabled={busy}
            >
              <span className="gsi-icon" aria-hidden="true">
                <svg viewBox="0 0 48 48" width="20" height="20">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                  <path fill="none" d="M0 0h48v48H0z" />
                </svg>
              </span>
              <span>{busy ? 'Signing in…' : 'Sign in with Google'}</span>
            </button>

            <p className="auth-footnote muted">
              Authentication uses Firebase Identity for Donut workspace access only. No email inbox permissions are requested.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
