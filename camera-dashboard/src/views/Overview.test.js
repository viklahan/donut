import { countLabels, sourceKind } from './Overview';

test('live box labels are counted, most common first', () => {
  const b = (l) => [l, 0.9, 0, 0, 1, 1];
  expect(countLabels([b('laptop'), b('red car'), b('red car')])).toEqual([['red car', 2], ['laptop', 1]]);
  expect(countLabels([])).toEqual([]);
});

test('only RTSP sources play live', () => {
  expect(sourceKind({ rtsp_url: 'rtsp://10.0.0.1/s' })).toBe('rtsp');
  expect(sourceKind({ rtsp_url: 'https://wzmedia.dot.ca.gov/D6/x.stream/playlist.m3u8' })).toBe('hls');
  expect(sourceKind({ rtsp_url: 'http://cam/snap.jpg' })).toBe('other');
});
