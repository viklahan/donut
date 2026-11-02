// Same-origin API client. Auth is an httpOnly session cookie set by /auth/login,
// so no credentials ever live in the JS bundle.
export const API = '/api/v1';

export class AuthError extends Error {}

export async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(`${API}${path}`, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) throw new AuthError('Not signed in');
  if (!r.ok) {
    let detail = r.statusText;
    try { const j = await r.json(); detail = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail); } catch {}
    throw new Error(detail);
  }
  return r.status === 204 ? null : r.json();
}
