import { camTitle, flow, mixFromReasoning, friendlyError, reviewQuestion, runStateLabel } from './util';

test('camTitle turns Caltrans codes into readable names', () => {
  expect(camTitle({ name: 'FRE-5-AT MANNING AVE' })).toBe('I-5 at Manning Ave');
  expect(camTitle({ name: 'FRE-168-AT HERNDON AVE' })).toBe('SR-168 at Herndon Ave');
  expect(camTitle({ name: 'ca_dot_manning' })).toBe('ca_dot_manning');
});

test('mixFromReasoning parses the per-class counts', () => {
  expect(mixFromReasoning('9 vehicles (3-cycle avg 10) | 2× red car, 1× white truck'))
    .toEqual([{ n: 2, label: 'red car' }, { n: 1, label: 'white truck' }]);
  expect(mixFromReasoning('')).toEqual([]);
});

test('flow uses analyzer thresholds', () => {
  const s = { heavy_traffic_min: 28, traffic_jam_min: 50 };
  expect(flow(5, s).key).toBe('normal');
  expect(flow(30, s).key).toBe('heavy');
  expect(flow(60, s).key).toBe('jam');
  expect(flow(null, s).key).toBe('none');
});

test('errors and review questions are plain language', () => {
  expect(friendlyError('unsupported stream URL')).toBe('Stream URL needs fixing');
  expect(reviewQuestion({ anomalies: ['1 pedestrian detected in roadway'] }).tag).toBe('Pedestrian');
});

const cams = n => Array.from({ length: n }, (_, i) => ({ id: String(i), is_active: true }));

test('top bar reports live cameras separately from interval ones', () => {
  expect(runStateLabel({ paused: true, interval_sec: 15, live_cameras: 2 }, cams(4))).toBe('Analyzer paused');
  expect(runStateLabel({ interval_sec: 15, live_cameras: 0 }, cams(4))).toBe('Analyzing every 15 s');
  expect(runStateLabel({ interval_sec: 15 }, cams(4))).toBe('Analyzing every 15 s');
  expect(runStateLabel({ interval_sec: 15, live_cameras: 2 }, cams(4))).toBe('2 live · 2 every 15 s');
  expect(runStateLabel({ interval_sec: 15, live_cameras: 3 }, cams(3))).toBe('3 live');
  expect(runStateLabel({ interval_sec: 15, live_cameras: 1 }, [{ is_active: false }, ...cams(2)])).toBe('1 live · 1 every 15 s');
});
