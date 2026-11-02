import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Cameras from './Cameras';
import { api } from '../api';

jest.mock('../api', () => ({ api: jest.fn() }));

const CATALOG = [
  { route: 'I-5', location: 'Avenal', name: 'FRE-5-AT RTE 269', slug: 'a', stream_url: 'https://x/a.m3u8', thumb_url: 'https://x/a.jpg' },
  { route: 'SR-99', location: 'Fresno', name: 'FRE-99-AT SHIELDS AVE', slug: 'b', stream_url: 'https://x/b.m3u8', thumb_url: 'https://x/b.jpg' },
];
const LIVE = {
  verdict: 'live', reason: 'Stream is responding and the snapshot is current', checked_at: new Date().toISOString(),
  stream: { ok: true, kind: 'hls', latency_ms: 261, resolution: '1920x1080' }, thumbnail: { ok: true, age_sec: 57 },
};
const OFF = {
  verdict: 'offline', reason: "Stream isn't responding (HTTP 404)", checked_at: new Date().toISOString(),
  stream: { ok: false, kind: 'hls', latency_ms: 90, error: 'HTTP 404' }, thumbnail: { ok: false, error: 'HTTP 404' },
};

function setup(cameras = []) {
  global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve(CATALOG) }));
  api.mockImplementation((path, opts) => {
    if (path === '/cameras/probe') return Promise.resolve(opts.body.stream_url.endsWith('a.m3u8') ? LIVE : OFF);
    return Promise.resolve([]);
  });
  const props = { cameras, now: Date.now(), run: (fn) => fn(), refresh: jest.fn(), notify: jest.fn() };
  return render(<Cameras {...props} />);
}

test('rows start Not checked; expanding one reveals its preview region', async () => {
  setup();
  const toggle = await screen.findByRole('button', { name: /I-5 at Rte 269/, expanded: false });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getAllByText('Not checked').length).toBeGreaterThan(0);
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('region', { name: 'Preview of I-5 at Rte 269' })).toBeInTheDocument();
});

test('Refresh check shows the API verdict, reason and details', async () => {
  setup();
  fireEvent.click(await screen.findByRole('button', { name: /I-5 at Rte 269/, expanded: false }));
  const region = screen.getByRole('region', { name: 'Preview of I-5 at Rte 269' });
  await act(async () => { fireEvent.click(within(region).getByRole('button', { name: /Refresh check/ })); });
  await waitFor(() => expect(within(region).getByText('Stream is responding and the snapshot is current.')).toBeInTheDocument());
  expect(within(region).getByText('261 ms')).toBeInTheDocument();
  expect(within(region).getByText('1920x1080')).toBeInTheDocument();
  expect(within(region).getByAltText('Latest still from I-5 at Rte 269')).toBeInTheDocument();
  expect(within(region).getByText('Captured 57 s ago')).toBeInTheDocument();
});

test('Check all probes every camera; an offline one warns before Add', async () => {
  setup();
  await screen.findByRole('button', { name: /I-5 at Rte 269/, expanded: false });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Check all/ })); });
  await waitFor(() => expect(screen.getByText(/Last full check/)).toBeInTheDocument());
  expect(api.mock.calls.filter(([p]) => p === '/cameras/probe')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: /SR-99 at Shields Ave/, expanded: false }));
  const region = screen.getByRole('region', { name: 'Preview of SR-99 at Shields Ave' });
  expect(within(region).getByText(/isn’t responding right now — add anyway\?/)).toBeInTheDocument();
  expect(within(region).getByText('Failed · HTTP 404')).toBeInTheDocument();
  expect(within(region).getByRole('button', { name: /Add camera/ })).toBeEnabled();
});

test('a status with no matches shows the empty state, and Clear filters brings rows back', async () => {
  setup();
  await screen.findByRole('button', { name: /I-5 at Rte 269/, expanded: false });
  fireEvent.click(screen.getByRole('button', { name: /^Stale/ }));
  expect(screen.getByText('No stale cameras on any route')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(screen.getByRole('button', { name: /I-5 at Rte 269/, expanded: false })).toBeInTheDocument();
});

test('a catalog camera already registered shows Added instead of Add', async () => {
  setup([{ id: '1', name: 'FRE-5-AT RTE 269', rtsp_url: 'https://x/a.m3u8', is_active: true, status: 'online',
           detection_count_24h: 5, created_at: new Date().toISOString() }]);
  await screen.findByRole('button', { name: 'Add SR-99 at Shields Ave' });
  expect(screen.getAllByRole('button', { name: /I-5 at Rte 269/, expanded: false })).toHaveLength(2); // yours + catalog
  expect(screen.queryByRole('button', { name: 'Add I-5 at Rte 269' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add SR-99 at Shields Ave' })).toBeInTheDocument();
});
