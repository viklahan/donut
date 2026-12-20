import { auth } from './firebase';

// Same-origin API client backed by Firebase Google Sign-In bearer tokens + session cookies.
export const API = '/api/v1';

export class AuthError extends Error {}

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const user = auth.currentUser;
  if (user) {
    try {
      const idToken = await user.getIdToken();
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
        if (user.email) headers['X-Donut-User-Email'] = user.email;
        if (user.uid) headers['X-Donut-User-Id'] = user.uid;
      }
    } catch {
      // Fall back to session cookie if token fetch is temporarily unavailable
    }
  }

  const r = await fetch(`${API}${path}`, {
    method,
    credentials: 'same-origin',
    headers: Object.keys(headers).length ? headers : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) throw new AuthError('Not signed in');
  if (!r.ok) {
    let detail = r.statusText;
    try {
      const j = await r.json();
      detail = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail);
    } catch {}
    throw new Error(detail);
  }
  return r.status === 204 ? null : r.json();
}
