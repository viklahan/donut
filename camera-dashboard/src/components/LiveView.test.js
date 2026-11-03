import { browserDelayMs, readStats } from './LiveView';
import { sparkPoints } from './Telemetry';
import { fmtDelay, view } from '../liveness';

const report = (rtp, pair) => new Map([['v', { type: 'inbound-rtp', kind: 'video', ...rtp }],
  ['p', { type: 'candidate-pair', nominated: true, state: 'succeeded', ...pair }]]);

test('stats are per-second deltas of the browser’s own WebRTC counters', () => {
  const a = readStats(report({ jitterBufferDelay: 1.0, jitterBufferEmittedCount: 100, framesDecoded: 100,
    totalDecodeTime: 0.5, bytesReceived: 1000000, framesPerSecond: 17, frameWidth: 2160, frameHeight: 3840,
    framesDropped: 0 }, { currentRoundTripTime: 0.002 }), null);
  expect(a.stats).toMatchObject({ fps: 17, bufferMs: null, decodeMs: null, kbps: null, rttMs: 2 });
  const b = readStats(report({ jitterBufferDelay: 2.7, jitterBufferEmittedCount: 117, framesDecoded: 117,
    totalDecodeTime: 0.534, bytesReceived: 1500000, framesPerSecond: 17, frameWidth: 2160, frameHeight: 3840,
    framesDropped: 1 }, { currentRoundTripTime: 0.003 }), a.next);
  expect(b.stats).toEqual({ fps: 17, width: 2160, height: 3840, bufferMs: 100, decodeMs: 2, rttMs: 3,
    dropped: 1, kbps: 4000, codec: null });
});

test('no video stats yet means nothing to show', () => {
  expect(readStats(new Map(), null).stats).toBeNull();
});

test('HLS delay comes from the playlist and reads as a range', () => {
  const v = view({ state: 'done', probe: { verdict: 'live', reason: 'ok', checked_at: 'x',
    stream: { ok: true, kind: 'hls', latency_ms: 200, target_sec: 12, segment_sec: 11.3,
      delay_min_sec: 11.3, delay_typical_sec: 36 } } });
  expect(fmtDelay(v.delay)).toBe('11–36 s behind live');
  expect(fmtDelay(null)).toBeNull();
  expect(fmtDelay({ min: 6, typical: null })).toBe('at least 6 s behind live');
});

test('codec name comes from the codec report the stream points at', () => {
  const r = new Map([['v', { type: 'inbound-rtp', kind: 'video', codecId: 'c1' }],
    ['c1', { type: 'codec', id: 'c1', mimeType: 'video/H264' }]]);
  expect(readStats(r, null).stats.codec).toBe('H264');
});

test('browser delay is buffer + decode + half the round trip, only once both are measured', () => {
  expect(browserDelayMs({ bufferMs: 100, decodeMs: 2, rttMs: 3 })).toBe(104);
  expect(browserDelayMs({ bufferMs: 100, decodeMs: 2, rttMs: null })).toBe(102);
  expect(browserDelayMs({ bufferMs: null, decodeMs: 2, rttMs: 3 })).toBeNull();
  expect(browserDelayMs(null)).toBeNull();
});

test('sparkline puts the newest sample at the right edge and skips gaps', () => {
  const s = (b) => ({ bufferMs: b, decodeMs: 0, rttMs: null });
  expect(sparkPoints([s(10)])).toBeNull();
  const pts = sparkPoints([s(null), s(40), s(50)]).split(' ');
  expect(pts).toHaveLength(2);
  expect(pts[1].startsWith('240.0,')).toBe(true);
});
