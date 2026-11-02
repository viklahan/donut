import { fmtAge, fmtMs, histogram, quantiles, ring, statusOf, view } from './liveness';

const probe = (over = {}) => ({
  verdict: 'live', reason: 'Stream is responding and the snapshot is current', checked_at: '2026-11-01T20:00:00Z',
  stream: { ok: true, kind: 'hls', latency_ms: 412, resolution: '1280x720', error: null },
  thumbnail: { ok: true, age_sec: 95, error: null }, ...over,
});

test('a row that was never checked says so, in grey', () => {
  const v = view(undefined);
  expect(v.key).toBe('unchecked');
  expect(statusOf(v.key)).toEqual({ label: 'Not checked', tone: 'idle' });
});

test('checking, and a check that could not run, are not verdicts about the camera', () => {
  expect(view({ state: 'checking' }).key).toBe('checking');
  const f = view({ state: 'failed', error: 'Admin only' });
  expect(f.key).toBe('failed');
  expect(f.reason).toMatch('Admin only');
  expect(statusOf('failed').tone).toBe('idle');
});

test('the verdict and its reason come from the API, unchanged', () => {
  const v = view({ state: 'done', probe: probe() });
  expect(v).toMatchObject({ key: 'live', kind: 'HLS', resolution: '1280x720', latencyMs: 412, thumbAge: '2 min', thumbOk: true });
  expect(v.reason).toBe('Stream is responding and the snapshot is current.');
});

test('a failed stream reports its error and no response time', () => {
  const v = view({ state: 'done', probe: probe({
    verdict: 'offline', reason: "Stream isn't responding (HTTP 404)",
    stream: { ok: false, kind: 'hls', latency_ms: 80, error: 'HTTP 404' },
    thumbnail: { ok: false, error: 'HTTP 404' },
  }) });
  expect(v).toMatchObject({ key: 'offline', latencyMs: null, streamError: 'HTTP 404', thumbOk: false, thumbError: 'HTTP 404', thumbAge: null });
});

test('formatting', () => {
  expect(fmtMs(412)).toBe('412 ms');
  expect(fmtMs(2840)).toBe('2.8 s');
  expect(fmtMs(null)).toBe('—');
  expect(fmtAge(40)).toBe('40 s');
  expect(fmtAge(47 * 60)).toBe('47 min');
  expect(fmtAge(3 * 3600)).toBe('3 h');
});

test('response-time summary', () => {
  expect(quantiles([])).toEqual({ median: null, p90: null });
  expect(quantiles([500, 100, 300, 900, 2500])).toEqual({ median: 500, p90: 2500 });
  expect(histogram([100, 299, 300, 950, 1500, 2500]).map(b => b.n)).toEqual([2, 1, 1, 1, 1]);
  expect(ring([[1, 'red'], [1, 'blue']])).toBe('conic-gradient(red 0.0deg 180.0deg, blue 180.0deg 360.0deg)');
});
