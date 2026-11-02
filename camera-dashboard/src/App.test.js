import { camTitle, flow, mixFromReasoning, friendlyError, reviewQuestion } from './util';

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
