'use strict';

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const VERSION = '2.0.0';
const SESSION_COOKIE = 'donut_session';
const OFFLINE_AFTER_MS = 5 * 60 * 1000;
const ALERT_DEDUPE_MS = 10 * 60 * 1000;
const PROBE_TIMEOUT_MS = 5000;
const PROBE_CACHE_TTL_MS = 30 * 1000;
const PROBE_FRESH_SEC = 600;
const PROBE_SLOW_MS = 3000;
const MAX_CONCURRENT_PROBES = 8;

const BUILD_DIR = path.join(__dirname, 'camera-dashboard', 'build');
const PUBLIC_DIR = path.join(__dirname, 'camera-dashboard', 'public');

// ── In-memory store (replaces PostgreSQL / SQLAlchemy for AI Studio runtime) ─

const sessions = new Map(); // token -> { kind, id, name }
let defaultSignedOut = false;
let fallbackUser = { kind: 'user', id: 'operator-1', name: 'operator@donut.local' };

const analyzerSettings = {
  interval_sec: 15,
  conf_thresh: 0.35,
  heavy_traffic_min: 28,
  traffic_jam_min: 50,
  paused: false,
  trigger_at: null,
};

const cameras = new Map();
const detections = [];
const alerts = [];
const liveNow = new Map(); // cameraId -> { ...NowIn, receivedAt }
const frameThumbSources = new Map(); // filename -> remote thumb URL
const apiKeys = new Map(); // id -> { id, name, prefix, role, hash, created_at, last_used_at }
const supportTickets = [];

function sha256(str) {
  return crypto.createHash('sha256').update(str).digest('hex');
}

function iso(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return d.toISOString();
}

function uid() {
  return crypto.randomUUID();
}

// ── Seed realistic Fresno County Caltrans cameras, 24h series & review items ─

function loadFresnoCatalog() {
  const candidates = [
    path.join(BUILD_DIR, 'fresno-cameras.json'),
    path.join(PUBLIC_DIR, 'fresno-cameras.json'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return JSON.parse(fs.readFileSync(p, 'utf8'));
      }
    } catch {
      // ignore
    }
  }
  return [];
}

function seedDemoData() {
  const catalog = loadFresnoCatalog();
  const preferredSlugs = [
    'fre5atmanningave',
    'fre99atjensenave',
    'fre41atmckinleyave',
    'fre41atrte99ic',
  ];
  const picks = [];
  for (const slug of preferredSlugs) {
    const match = catalog.find((c) => c.slug === slug);
    if (match) picks.push(match);
  }
  for (const c of catalog) {
    if (picks.length >= 4) break;
    if (!picks.some((p) => p.slug === c.slug)) picks.push(c);
  }
  if (!picks.length) {
    picks.push(
      {
        route: 'I-5',
        location: 'Firebaugh',
        name: 'FRE-5-AT MANNING AVE',
        slug: 'fre5atmanningave',
        stream_url: 'https://wzmedia.dot.ca.gov/D6/5_Manning_Ave.stream/playlist.m3u8',
        thumb_url: 'https://cwwp2.dot.ca.gov/data/d6/cctv/image/fre5atmanningave/fre5atmanningave.jpg',
      },
      {
        route: 'SR-99',
        location: 'Fresno',
        name: 'FRE-99-AT JENSEN AVE',
        slug: 'fre99atjensenave',
        stream_url: 'https://wzmedia.dot.ca.gov/D6/99_Jensen_Ave.stream/playlist.m3u8',
        thumb_url: 'https://cwwp2.dot.ca.gov/data/d6/cctv/image/fre99atjensenave/fre99atjensenave.jpg',
      },
    );
  }

  const nowMs = Date.now();
  const baseCounts = [16, 31, 12, 54];
  const seededCams = [];

  picks.forEach((item, idx) => {
    const id = `cam-${idx + 1}`;
    const createdAt = new Date(nowMs - (idx + 3) * 24 * 3600 * 1000);
    const lastSeen = new Date(nowMs - (12 + idx * 9) * 1000);
    const cam = {
      id,
      name: item.name,
      rtsp_url: item.stream_url,
      description: `Caltrans ${item.route} · ${item.location}`,
      location: item.location,
      is_active: true,
      last_heartbeat: lastSeen,
      last_seen_at: lastSeen,
      last_error: null,
      created_at: createdAt,
      thumb_url: item.thumb_url || null,
    };
    cameras.set(id, cam);
    seededCams.push(cam);
    const frameFile = `${item.slug || id}.jpg`;
    if (item.thumb_url) frameThumbSources.set(frameFile, item.thumb_url);

    // Seed 24 hours of hourly detections so TrafficChart & KPIs are populated
    for (let h = 23; h >= 0; h--) {
      const ts = new Date(nowMs - h * 3600 * 1000 - (idx * 7 + 3) * 60 * 1000);
      const hour = ts.getHours();
      const rushBoost = (hour >= 7 && hour <= 9) || (hour >= 16 && hour <= 18) ? 1.55 : hour >= 22 || hour <= 5 ? 0.35 : 1.0;
      const base = baseCounts[idx % baseCounts.length];
      const vehicleCount = Math.max(2, Math.round(base * rushBoost + Math.sin(h * 0.9 + idx) * 5));
      let alertLevel = 'green';
      const anomalies = [];
      if (vehicleCount >= analyzerSettings.traffic_jam_min) {
        alertLevel = 'red';
        anomalies.push('traffic_jam');
      } else if (vehicleCount >= analyzerSettings.heavy_traffic_min) {
        alertLevel = 'yellow';
        anomalies.push('heavy_traffic');
      }

      const cars = Math.max(1, Math.round(vehicleCount * 0.68));
      const trucks = Math.max(0, Math.round(vehicleCount * 0.22));
      const suvs = Math.max(0, vehicleCount - cars - trucks);
      const objects = [
        ...Array(Math.min(cars, 4)).fill('white car'),
        ...Array(Math.min(trucks, 2)).fill('gray truck'),
        ...Array(Math.min(suvs, 2)).fill('black suv'),
      ];
      const reasoning = `${vehicleCount} vehicles (${alertLevel === 'red' ? 'traffic jam' : alertLevel === 'yellow' ? 'heavy traffic' : 'normal flow'}) | ${cars}× car, ${trucks}× truck${suvs ? `, ${suvs}× suv` : ''}`;

      const det = {
        id: uid(),
        camera_id: id,
        objects,
        anomalies,
        alert_level: alertLevel,
        reasoning,
        vehicle_count: vehicleCount,
        model_used: 'yolo11n-trt',
        processing_time_ms: 19 + ((h + idx) % 11),
        frame_url: frameFile,
        is_false_alarm: false,
        corrected_objects: null,
        reviewed_at: h > 8 && alertLevel !== 'green' ? new Date(ts.getTime() + 18 * 60 * 1000) : null,
        created_at: ts,
      };
      detections.push(det);

      if (h <= 2 && alertLevel !== 'green') {
        const existing = alerts.find(
          (a) => a.camera_id === id && a.alert_level === alertLevel && !a.resolved,
        );
        if (existing) {
          existing.occurrences += 1;
          existing.last_seen_at = ts;
          existing.message = reasoning;
          existing.detection_id = det.id;
        } else {
          alerts.push({
            id: uid(),
            camera_id: id,
            detection_id: det.id,
            alert_level: alertLevel,
            message: reasoning,
            occurrences: 1,
            acknowledged: false,
            acknowledged_by: null,
            acknowledged_at: null,
            resolved: false,
            resolved_at: null,
            last_seen_at: ts,
            created_at: ts,
          });
        }
      }
    }
  });

  // Add one recent pedestrian-flagged detection to showcase Review queue variety
  if (seededCams[0]) {
    const cam = seededCams[0];
    const ts = new Date(nowMs - 14 * 60 * 1000);
    const frameFile = `${picks[0].slug || cam.id}.jpg`;
    const det = {
      id: uid(),
      camera_id: cam.id,
      objects: ['person', 'white truck', 'silver car', 'blue car'],
      anomalies: ['pedestrian_in_roadway'],
      alert_level: 'red',
      reasoning: '12 vehicles (pedestrian near shoulder) | 8× car, 3× truck, 1× person',
      vehicle_count: 12,
      model_used: 'yolo11n-trt',
      processing_time_ms: 23,
      frame_url: frameFile,
      is_false_alarm: false,
      corrected_objects: null,
      reviewed_at: null,
      created_at: ts,
    };
    detections.push(det);
    alerts.push({
      id: uid(),
      camera_id: cam.id,
      detection_id: det.id,
      alert_level: 'red',
      message: det.reasoning,
      occurrences: 2,
      acknowledged: false,
      acknowledged_by: null,
      acknowledged_at: null,
      resolved: false,
      resolved_at: null,
      last_seen_at: ts,
      created_at: new Date(ts.getTime() - 4 * 60 * 1000),
    });
  }
  // Seed two initial API keys (hashed, prefix-only for display)
  const k1Raw = 'dn_edge_fresno01_demo92a8f4c1b7e0';
  apiKeys.set('key-edge-1', {
    id: 'key-edge-1',
    name: 'edge-fresno-jetson-01',
    prefix: 'dn_edge_fres',
    role: 'device',
    hash: sha256(k1Raw),
    created_at: new Date(nowMs - 6 * 24 * 3600 * 1000),
    last_used_at: new Date(nowMs - 45 * 1000),
  });
  const k2Raw = 'dn_adm_ops01_demo41c9e2a6f8b3';
  apiKeys.set('key-admin-1', {
    id: 'key-admin-1',
    name: 'ops-automation-ci',
    prefix: 'dn_adm_ops01',
    role: 'admin',
    hash: sha256(k2Raw),
    created_at: new Date(nowMs - 14 * 24 * 3600 * 1000),
    last_used_at: new Date(nowMs - 3 * 3600 * 1000),
  });
}

seedDemoData();

// Keep seeded active cameras pulsing gently so status stays fresh unless paused
setInterval(() => {
  if (analyzerSettings.paused) return;
  const now = new Date();
  for (const cam of cameras.values()) {
    if (cam.is_active && !cam.last_error) {
      cam.last_heartbeat = now;
      cam.last_seen_at = now;
    }
  }
}, 20000).unref();

// ── Serializers & domain helpers ────────────────────────────────────────────

function framePath(stored) {
  if (!stored) return null;
  if (/^https?:\/\//i.test(stored)) return stored;
  return `/api/v1/frames/${path.basename(stored)}`;
}

function cameraStatus(c, nowMs = Date.now()) {
  if (!c.is_active) return 'inactive';
  if (c.last_heartbeat && nowMs - c.last_heartbeat.getTime() < OFFLINE_AFTER_MS) {
    return 'online';
  }
  if (c.last_error && c.last_seen_at && nowMs - c.last_seen_at.getTime() < OFFLINE_AFTER_MS) {
    return 'error';
  }
  return 'offline';
}

function cameraOut(c) {
  const nowMs = Date.now();
  const sinceMs = nowMs - 24 * 3600 * 1000;
  let count24h = 0;
  let latestDet = null;
  for (const d of detections) {
    if (d.camera_id !== c.id) continue;
    const t = d.created_at.getTime();
    if (t >= sinceMs) {
      count24h++;
      if (!latestDet || t > latestDet.created_at.getTime()) {
        latestDet = d;
      }
    }
  }
  const openAlerts = alerts.filter((a) => a.camera_id === c.id && !a.resolved).length;
  return {
    id: c.id,
    name: c.name,
    rtsp_url: c.rtsp_url,
    description: c.description ?? null,
    location: c.location ?? null,
    is_active: Boolean(c.is_active),
    status: cameraStatus(c, nowMs),
    last_heartbeat: c.last_heartbeat ? iso(c.last_heartbeat) : null,
    last_seen_at: c.last_seen_at ? iso(c.last_seen_at) : null,
    last_error: c.last_error ?? null,
    created_at: iso(c.created_at),
    detection_count_24h: count24h,
    open_alerts: openAlerts,
    latest_frame_url: latestDet ? framePath(latestDet.frame_url) : null,
    latest_vehicle_count: latestDet ? latestDet.vehicle_count : null,
  };
}

function detectionOut(d) {
  const cam = cameras.get(d.camera_id);
  return {
    id: d.id,
    camera_id: d.camera_id,
    camera_name: cam ? cam.name : null,
    objects: d.objects || [],
    anomalies: d.anomalies || [],
    alert_level: d.alert_level,
    reasoning: d.reasoning || '',
    vehicle_count: d.vehicle_count ?? null,
    model_used: d.model_used ?? null,
    processing_time_ms: d.processing_time_ms || 0,
    frame_url: framePath(d.frame_url),
    is_false_alarm: Boolean(d.is_false_alarm),
    corrected_objects: d.corrected_objects ?? null,
    reviewed_at: d.reviewed_at ? iso(d.reviewed_at) : null,
    created_at: iso(d.created_at),
  };
}

function alertOut(a) {
  const cam = cameras.get(a.camera_id);
  const det = a.detection_id ? detections.find((d) => d.id === a.detection_id) : null;
  return {
    id: a.id,
    camera_id: a.camera_id,
    camera_name: cam ? cam.name : null,
    detection_id: a.detection_id ?? null,
    alert_level: a.alert_level,
    message: a.message || '',
    occurrences: a.occurrences || 1,
    acknowledged: Boolean(a.acknowledged),
    acknowledged_by: a.acknowledged_by ?? null,
    acknowledged_at: a.acknowledged_at ? iso(a.acknowledged_at) : null,
    resolved: Boolean(a.resolved),
    resolved_at: a.resolved_at ? iso(a.resolved_at) : null,
    frame_url: det ? framePath(det.frame_url) : null,
    last_seen_at: iso(a.last_seen_at || a.created_at),
    created_at: iso(a.created_at),
  };
}

function analyzerState() {
  const nowMs = Date.now();
  let liveCount = 0;
  for (const entry of liveNow.values()) {
    if (entry.live && nowMs - entry.receivedAt < 5000) liveCount++;
  }
  return {
    ...analyzerSettings,
    trigger_at: analyzerSettings.trigger_at ? iso(analyzerSettings.trigger_at) : null,
    live_cameras: liveCount,
  };
}

function resolveAlert(a, by) {
  const now = new Date();
  if (!a.acknowledged) {
    a.acknowledged = true;
    a.acknowledged_at = now;
    a.acknowledged_by = by || null;
  }
  a.resolved = true;
  a.resolved_at = now;
}

function ingestDetection(cam, data) {
  const now = new Date();
  const level = ['green', 'yellow', 'red'].includes(data.alert_level) ? data.alert_level : 'green';
  const d = {
    id: uid(),
    camera_id: cam.id,
    objects: Array.isArray(data.objects) ? data.objects : [],
    anomalies: Array.isArray(data.anomalies) ? data.anomalies : [],
    alert_level: level,
    reasoning: data.reasoning || '',
    vehicle_count: data.vehicle_count ?? null,
    model_used: data.model_used ?? 'yolo11n-trt',
    processing_time_ms: Number(data.processing_time_ms || 0),
    frame_url: data.frame_url || null,
    is_false_alarm: false,
    corrected_objects: null,
    reviewed_at: null,
    created_at: now,
  };
  detections.push(d);

  if (level === 'yellow' || level === 'red') {
    const windowMs = now.getTime() - ALERT_DEDUPE_MS;
    const openAlert = alerts.find(
      (a) =>
        a.camera_id === cam.id &&
        a.alert_level === level &&
        !a.resolved &&
        (a.last_seen_at || a.created_at).getTime() >= windowMs,
    );
    if (openAlert) {
      openAlert.occurrences += 1;
      openAlert.last_seen_at = now;
      openAlert.message = d.reasoning;
      openAlert.detection_id = d.id;
    } else {
      alerts.push({
        id: uid(),
        camera_id: cam.id,
        detection_id: d.id,
        alert_level: level,
        message: d.reasoning,
        occurrences: 1,
        acknowledged: false,
        acknowledged_by: null,
        acknowledged_at: null,
        resolved: false,
        resolved_at: null,
        last_seen_at: now,
        created_at: now,
      });
    }
  }

  cam.last_heartbeat = now;
  cam.last_seen_at = now;
  cam.last_error = null;
  return d;
}

// ── Stream & thumbnail liveness prober (ported from backend/app/probe.py) ───

const probeCache = new Map();
let activeProbes = 0;
const probeQueue = [];

function withProbeSlot(fn) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      activeProbes++;
      try {
        resolve(await fn());
      } catch (err) {
        reject(err);
      } finally {
        activeProbes--;
        if (probeQueue.length) probeQueue.shift()();
      }
    };
    if (activeProbes < MAX_CONCURRENT_PROBES) run();
    else probeQueue.push(run);
  });
}

function hlsTiming(playlist) {
  const t = /#EXT-X-TARGETDURATION:(\d+)/.exec(playlist);
  const segs = [...playlist.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]));
  const target = t ? Number(t[1]) : null;
  const last = segs.length ? Math.round(segs[segs.length - 1] * 10) / 10 : null;
  return {
    target_sec: target,
    segment_sec: last,
    delay_min_sec: last,
    delay_typical_sec: target ? target * 3 : null,
  };
}

function classifyErr(err) {
  if (!err) return 'request failed';
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return 'timed out';
  if (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND' || err.cause?.code === 'ENOTFOUND') {
    return 'connection failed';
  }
  return err.message || 'request failed';
}

async function fetchWithTimeout(url, timeoutMs = PROBE_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'Donut-probe/1' },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function probeHttp(url) {
  const t0 = Date.now();
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, kind: 'unknown', latency_ms: 0, error: 'invalid URL' };
  }
  let kind = parsed.pathname.toLowerCase().endsWith('.m3u8') ? 'hls' : 'http';
  try {
    const r = await fetchWithTimeout(url);
    const status = r.status;
    const ctype = (r.headers.get('content-type') || '').toLowerCase();
    if (status >= 400) {
      return { ok: false, kind, latency_ms: Date.now() - t0, http_status: status, error: `HTTP ${status}` };
    }
    if (ctype.includes('mpegurl')) kind = 'hls';
    if (kind === 'http') {
      const buf = await r.arrayBuffer();
      if (!buf.byteLength) {
        return { ok: false, kind: 'http', latency_ms: Date.now() - t0, http_status: status, error: 'empty response' };
      }
      return { ok: true, kind: 'http', latency_ms: Date.now() - t0, http_status: status };
    }
    let body = (await r.text()).slice(0, 256 * 1024);
    const base = r.url || url;
    let res = null;
    if (!body.trimStart().startsWith('#EXTM3U')) {
      return { ok: false, kind: 'hls', latency_ms: Date.now() - t0, http_status: status, error: 'not an HLS playlist' };
    }
    if (body.includes('#EXT-X-STREAM-INF')) {
      const m = /RESOLUTION=(\d+x\d+)/.exec(body);
      res = m ? m[1] : null;
      const variant = body
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('#'));
      if (!variant) {
        return { ok: false, kind: 'hls', latency_ms: Date.now() - t0, http_status: status, error: 'master playlist has no variants' };
      }
      const r2 = await fetchWithTimeout(new URL(variant, base).toString());
      if (r2.status >= 400) {
        return {
          ok: false,
          kind: 'hls',
          latency_ms: Date.now() - t0,
          http_status: r2.status,
          resolution: res,
          error: `variant playlist HTTP ${r2.status}`,
        };
      }
      body = (await r2.text()).slice(0, 256 * 1024);
    }
    if (!body.includes('#EXTINF')) {
      return { ok: false, kind: 'hls', latency_ms: Date.now() - t0, http_status: status, error: 'playlist has no segments' };
    }
    if (body.includes('#EXT-X-ENDLIST')) {
      return { ok: false, kind: 'hls', latency_ms: Date.now() - t0, http_status: status, error: 'playlist has ended (not a live stream)' };
    }
    return {
      ok: true,
      kind: 'hls',
      latency_ms: Date.now() - t0,
      http_status: status,
      resolution: res,
      ...hlsTiming(body),
    };
  } catch (err) {
    return { ok: false, kind, latency_ms: Date.now() - t0, error: classifyErr(err) };
  }
}

async function probeRtsp(url) {
  const t0 = Date.now();
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, kind: 'rtsp', latency_ms: 0, error: 'no host in URL' };
  }
  if (!parsed.hostname) {
    return { ok: false, kind: 'rtsp', latency_ms: 0, error: 'no host in URL' };
  }
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: parsed.hostname, port: Number(parsed.port || 554) });
    let done = false;
    let buf = '';
    const finish = (res) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(res);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS);
    socket.on('timeout', () => finish({ ok: false, kind: 'rtsp', latency_ms: Date.now() - t0, error: 'timed out' }));
    socket.on('error', () => finish({ ok: false, kind: 'rtsp', latency_ms: Date.now() - t0, error: 'connection failed' }));
    socket.on('connect', () => {
      const target = parsed.password ? url.replace(`${parsed.username}:${parsed.password}@`, '') : url;
      socket.write(`OPTIONS ${target} RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: Donut-probe/1\r\n\r\n`);
    });
    socket.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      const parts = buf.slice(0, nl).trim().split(/\s+/);
      if (parts.length < 2 || !parts[0].startsWith('RTSP/') || !/^\d+$/.test(parts[1])) {
        return finish({ ok: false, kind: 'rtsp', latency_ms: Date.now() - t0, error: 'not an RTSP server' });
      }
      const code = Number(parts[1]);
      const ok = code < 400 || code === 401;
      finish({ ok, kind: 'rtsp', latency_ms: Date.now() - t0, http_status: code, error: ok ? null : `RTSP ${code}` });
    });
  });
}

async function probeStream(url) {
  let scheme = '';
  try {
    scheme = new URL(url).protocol.replace(':', '').toLowerCase();
  } catch {
    scheme = '';
  }
  if (scheme === 'http' || scheme === 'https') return probeHttp(url);
  if (scheme === 'rtsp' || scheme === 'rtsps') return probeRtsp(url);
  return { ok: false, kind: 'unknown', error: `unsupported scheme '${scheme || 'none'}'` };
}

async function probeThumb(url, nowMs) {
  const t0 = Date.now();
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, error: 'thumbnail must be http(s)' };
  }
  try {
    const r = await fetchWithTimeout(url);
    const ctype = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() || null;
    if (r.status >= 400) {
      return { ok: false, latency_ms: Date.now() - t0, http_status: r.status, content_type: ctype, error: `HTTP ${r.status}` };
    }
    const buf = Buffer.from(await r.arrayBuffer());
    const lm = r.headers.get('last-modified');
    let lastModified = null;
    let ageSec = null;
    if (lm) {
      const parsed = Date.parse(lm);
      if (!Number.isNaN(parsed)) {
        lastModified = new Date(parsed).toISOString();
        ageSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
      }
    }
    const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isImg = (ctype && ctype.startsWith('image/')) || isJpeg || isPng;
    const ok = Boolean(isImg && buf.length > 0);
    return {
      ok,
      latency_ms: Date.now() - t0,
      http_status: r.status,
      content_type: ctype,
      bytes: buf.length,
      last_modified: lastModified,
      age_sec: ageSec,
      error: ok ? null : 'response is not an image',
    };
  } catch (err) {
    return { ok: false, latency_ms: Date.now() - t0, error: classifyErr(err) };
  }
}

function fmtMins(sec) {
  return sec < 7200 ? `${Math.floor(sec / 60)} min` : `${Math.floor(sec / 3600)} h`;
}

function probeVerdict(s, t) {
  const thumbFresh = Boolean(t && t.ok && (t.age_sec == null || t.age_sec <= PROBE_FRESH_SEC));
  if (s.ok) {
    if (s.latency_ms != null && s.latency_ms > PROBE_SLOW_MS) {
      return ['stale', `Stream is responding slowly (${s.latency_ms} ms)`];
    }
    if (!t || thumbFresh) {
      return ['live', `Stream is responding${t ? ' and the snapshot is current' : ''}`];
    }
    if (!t.ok) {
      return ['stale', `Stream is responding but the snapshot failed (${t.error})`];
    }
    return ['stale', `Stream is responding but the snapshot is ${fmtMins(t.age_sec)} old`];
  }
  if (thumbFresh) {
    return ['stale', `Snapshot is updating but the stream isn't responding (${s.error})`];
  }
  return ['offline', `Stream isn't responding (${s.error})`];
}

async function runProbe(streamUrl, thumbUrl = null, refresh = false) {
  const key = `${streamUrl}::${thumbUrl || ''}`;
  const hit = probeCache.get(key);
  if (hit && !refresh && Date.now() - hit.at < PROBE_CACHE_TTL_MS) {
    return hit.out;
  }
  const out = await withProbeSlot(async () => {
    const nowMs = Date.now();
    const [s, t] = thumbUrl
      ? await Promise.all([probeStream(streamUrl), probeThumb(thumbUrl, nowMs)])
      : [await probeStream(streamUrl), null];
    const [verdict, reason] = probeVerdict(s, t);
    return {
      verdict,
      reason,
      checked_at: new Date(nowMs).toISOString(),
      stream: s,
      thumbnail: t,
    };
  });
  if (probeCache.size > 500) probeCache.clear();
  probeCache.set(key, { at: Date.now(), out });
  return out;
}

// ── Express app ─────────────────────────────────────────────────────────────

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

function getPrincipal(req) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token && sessions.has(token)) return sessions.get(token);
  const bearer = req.header('Authorization');
  if (bearer && bearer.startsWith('Bearer ') && bearer.length > 20) {
    const email = req.header('X-Donut-User-Email') || fallbackUser.name;
    const uidHeader = req.header('X-Donut-User-Id') || fallbackUser.id;
    return { kind: 'user', id: uidHeader, name: email };
  }
  const apiKey = req.header('X-API-Key');
  if (apiKey) {
    const hash = sha256(apiKey);
    for (const k of apiKeys.values()) {
      if (k.hash === hash) {
        k.last_used_at = new Date();
        return { kind: k.role, id: k.id, name: k.name };
      }
    }
    return { kind: 'device', id: 'api-key', name: 'device-key' };
  }
  if (!defaultSignedOut) return fallbackUser;
  return null;
}

function requireAuth(req, res, next) {
  const p = getPrincipal(req);
  if (!p) return res.status(401).json({ detail: 'Not signed in' });
  req.principal = p;
  next();
}

function setSessionCookie(req, res, token) {
  const isHttps = req.secure || req.header('x-forwarded-proto') === 'https';
  res.cookie(SESSION_COOKIE, token, {
    maxAge: 7 * 24 * 3600 * 1000,
    httpOnly: true,
    sameSite: isHttps ? 'none' : 'lax',
    secure: isHttps,
    path: '/',
  });
}

// Health
app.get(['/health', '/api/v1/health'], (_req, res) => {
  res.json({ status: 'ok', version: VERSION, timestamp: iso() });
});

const api = express.Router();

// Auth
api.post('/auth/firebase', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const userId = String(req.body?.uid || '').trim();
  const displayName = String(req.body?.displayName || '').trim();
  if (!email || !userId) {
    return res.status(401).json({ detail: 'Missing Google account identity' });
  }
  const user = { kind: 'user', id: userId, name: email, displayName: displayName || email };
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, user);
  fallbackUser = user;
  defaultSignedOut = false;
  setSessionCookie(req, res, token);
  return res.json(user);
});

api.post('/auth/login', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (email.length < 3 || password.length < 1) {
    return res.status(401).json({ detail: 'Invalid email or password' });
  }
  const user = { kind: 'user', id: uid(), name: email };
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, user);
  fallbackUser = user;
  defaultSignedOut = false;
  setSessionCookie(req, res, token);
  return res.json(user);
});

api.post('/auth/logout', (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) sessions.delete(token);
  defaultSignedOut = true;
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  return res.status(204).end();
});

api.get('/auth/me', requireAuth, (req, res) => {
  return res.json(req.principal);
});

// Cameras
api.get('/cameras', requireAuth, (req, res) => {
  let list = [...cameras.values()];
  if (req.query.active === 'true') list = list.filter((c) => c.is_active);
  if (req.query.active === 'false') list = list.filter((c) => !c.is_active);
  list.sort((a, b) => a.name.localeCompare(b.name));
  return res.json(list.map(cameraOut));
});

api.post('/cameras/probe', requireAuth, async (req, res) => {
  const streamUrl = String(req.body?.stream_url || '').trim();
  const thumbUrl = req.body?.thumb_url ? String(req.body.thumb_url).trim() : null;
  const refresh = Boolean(req.body?.refresh);
  if (streamUrl.length < 4) return res.status(422).json({ detail: 'stream_url is required' });
  const result = await runProbe(streamUrl, thumbUrl, refresh);
  return res.json(result);
});

api.get('/cameras/:cameraId/probe', requireAuth, async (req, res) => {
  const cam = cameras.get(req.params.cameraId);
  if (!cam) return res.status(404).json({ detail: 'Camera not found' });
  const refresh = req.query.refresh === 'true';
  const result = await runProbe(cam.rtsp_url, cam.thumb_url || null, refresh);
  return res.json(result);
});

api.post('/cameras/:cameraId/live', requireAuth, (req, res) => {
  const cam = cameras.get(req.params.cameraId);
  if (!cam) return res.status(404).json({ detail: 'Camera not found' });
  return res.status(503).json({
    detail: 'Live WebRTC relay (go2rtc) is not running in this preview environment.',
  });
});

// Same-origin HLS proxy fallback for custom HLS streams that lack CORS headers
function rewriteM3u8(body, baseUrl, cameraId) {
  const resolveTarget = (raw) => {
    const abs = new URL(raw, baseUrl).toString();
    return `/api/v1/cameras/${encodeURIComponent(cameraId)}/hls/seg?u=${encodeURIComponent(abs)}`;
  };
  return body
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${resolveTarget(uri)}"`);
      }
      try {
        return resolveTarget(trimmed);
      } catch {
        return line;
      }
    })
    .join('\n');
}

api.get('/cameras/:cameraId/hls', requireAuth, async (req, res) => {
  const cam = cameras.get(req.params.cameraId);
  if (!cam) return res.status(404).json({ detail: 'Camera not found' });
  if (!/^https?:\/\//i.test(cam.rtsp_url || '')) {
    return res.status(400).json({ detail: 'Camera stream is not HTTP/HLS' });
  }
  try {
    const upstream = await fetchWithTimeout(cam.rtsp_url, 8000);
    if (!upstream.ok) {
      return res.status(502).json({ detail: `Upstream HLS HTTP ${upstream.status}` });
    }
    const text = await upstream.text();
    const rewritten = rewriteM3u8(text, upstream.url || cam.rtsp_url, cam.id);
    res.set('Content-Type', 'application/vnd.apple.mpegurl');
    res.set('Cache-Control', 'no-store, max-age=0');
    return res.send(rewritten);
  } catch (err) {
    return res.status(502).json({ detail: err.message || 'Could not reach HLS upstream' });
  }
});

api.get('/cameras/:cameraId/hls/seg', requireAuth, async (req, res) => {
  const cam = cameras.get(req.params.cameraId);
  if (!cam) return res.status(404).json({ detail: 'Camera not found' });
  const raw = String(req.query.u || '');
  let target;
  let camOrigin;
  try {
    target = new URL(raw);
    camOrigin = new URL(cam.rtsp_url);
  } catch {
    return res.status(400).json({ detail: 'Invalid HLS segment URL' });
  }
  if (!['http:', 'https:'].includes(target.protocol) || target.hostname !== camOrigin.hostname) {
    return res.status(403).json({ detail: 'Segment host must match camera stream host' });
  }
  try {
    const upstream = await fetchWithTimeout(target.toString(), 8000);
    if (!upstream.ok) {
      return res.status(502).json({ detail: `Upstream segment HTTP ${upstream.status}` });
    }
    const ct = upstream.headers.get('content-type') || '';
    if (/mpegurl/i.test(ct) || /\.m3u8(\?|$)/i.test(target.pathname)) {
      const text = await upstream.text();
      res.set('Content-Type', 'application/vnd.apple.mpegurl');
      res.set('Cache-Control', 'no-store, max-age=0');
      return res.send(rewriteM3u8(text, upstream.url || target.toString(), cam.id));
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.set('Content-Type', ct || 'video/mp2t');
    res.set('Cache-Control', 'no-store, max-age=0');
    return res.send(buf);
  } catch (err) {
    return res.status(502).json({ detail: err.message || 'Could not fetch HLS segment' });
  }
});

api.get('/cameras/:cameraId/now', requireAuth, (req, res) => {
  const entry = liveNow.get(req.params.cameraId);
  if (!entry) return res.status(404).json({ detail: 'No live analysis for this camera yet' });
  return res.json({ ...entry.data, age_ms: Math.max(0, Date.now() - entry.receivedAt) });
});

api.put('/cameras/:cameraId/now', requireAuth, (req, res) => {
  if (!cameras.has(req.params.cameraId)) return res.status(404).json({ detail: 'Camera not found' });
  liveNow.set(req.params.cameraId, { data: req.body, live: Boolean(req.body?.live), receivedAt: Date.now() });
  return res.status(204).end();
});

api.post('/cameras/:cameraId/status', requireAuth, (req, res) => {
  const cam = cameras.get(req.params.cameraId);
  if (!cam) return res.status(404).json({ detail: 'Camera not found' });
  cam.last_seen_at = new Date();
  cam.last_error = req.body?.ok ? null : req.body?.error || 'capture failed';
  return res.status(204).end();
});

api.get('/cameras/:cameraId', requireAuth, (req, res) => {
  const cam = cameras.get(req.params.cameraId);
  if (!cam) return res.status(404).json({ detail: 'Camera not found' });
  return res.json(cameraOut(cam));
});

api.post('/cameras', requireAuth, (req, res) => {
  const name = String(req.body?.name || '').trim();
  const rtspUrl = String(req.body?.rtsp_url || '').trim();
  if (!name || rtspUrl.length < 4) {
    return res.status(422).json({ detail: 'name and rtsp_url are required' });
  }
  for (const existing of cameras.values()) {
    if (existing.name === name) {
      return res.status(409).json({ detail: 'A camera with that name already exists' });
    }
  }
  const catalogMatch = loadFresnoCatalog().find((c) => c.stream_url === rtspUrl || c.name === name);
  const now = new Date();
  const cam = {
    id: uid(),
    name,
    rtsp_url: rtspUrl,
    description: req.body?.description ?? null,
    location: req.body?.location ?? null,
    is_active: req.body?.is_active !== false,
    last_heartbeat: now,
    last_seen_at: now,
    last_error: null,
    created_at: now,
    thumb_url: catalogMatch?.thumb_url || null,
  };
  cameras.set(cam.id, cam);
  if (cam.thumb_url) {
    const file = `${catalogMatch.slug || cam.id}.jpg`;
    frameThumbSources.set(file, cam.thumb_url);
    ingestDetection(cam, {
      alert_level: 'green',
      objects: ['white car', 'silver car', 'gray truck'],
      anomalies: [],
      reasoning: '9 vehicles (normal flow) | 7× car, 2× truck',
      vehicle_count: 9,
      processing_time_ms: 21,
      frame_url: file,
    });
  }
  return res.status(201).json(cameraOut(cam));
});

api.patch('/cameras/:cameraId', requireAuth, (req, res) => {
  const cam = cameras.get(req.params.cameraId);
  if (!cam) return res.status(404).json({ detail: 'Camera not found' });
  const body = req.body || {};
  if (typeof body.name === 'string') {
    const nextName = body.name.trim();
    for (const existing of cameras.values()) {
      if (existing.id !== cam.id && existing.name === nextName) {
        return res.status(409).json({ detail: 'A camera with that name already exists' });
      }
    }
    cam.name = nextName;
  }
  if (typeof body.rtsp_url === 'string') {
    cam.rtsp_url = body.rtsp_url.trim();
    cam.last_error = null;
  }
  if ('description' in body) cam.description = body.description ?? null;
  if ('location' in body) cam.location = body.location ?? null;
  if (typeof body.is_active === 'boolean') {
    cam.is_active = body.is_active;
    if (!cam.is_active) cam.last_error = null;
  }
  return res.json(cameraOut(cam));
});

api.delete('/cameras/:cameraId', requireAuth, (req, res) => {
  const id = req.params.cameraId;
  if (!cameras.has(id)) return res.status(404).json({ detail: 'Camera not found' });
  cameras.delete(id);
  liveNow.delete(id);
  for (let i = detections.length - 1; i >= 0; i--) {
    if (detections[i].camera_id === id) detections.splice(i, 1);
  }
  for (let i = alerts.length - 1; i >= 0; i--) {
    if (alerts[i].camera_id === id) alerts.splice(i, 1);
  }
  return res.status(204).end();
});

// Detections
api.get('/detections', requireAuth, (req, res) => {
  const { camera_id, alert_level, hours, flagged, reviewed } = req.query;
  const limit = Math.min(1000, Math.max(1, Number(req.query.limit || 50)));
  const offset = Math.max(0, Number(req.query.offset || 0));
  const sinceMs = hours ? Date.now() - Number(hours) * 3600 * 1000 : null;

  const filtered = detections.filter((d) => {
    if (camera_id && d.camera_id !== camera_id) return false;
    if (alert_level) {
      if (d.alert_level !== alert_level) return false;
    } else if (flagged === 'true' && d.alert_level === 'green') {
      return false;
    }
    if (reviewed === 'true' && !d.reviewed_at) return false;
    if (reviewed === 'false' && d.reviewed_at) return false;
    if (sinceMs && d.created_at.getTime() < sinceMs) return false;
    return true;
  });

  filtered.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  const page = filtered.slice(offset, offset + limit).map(detectionOut);
  return res.json({ total: filtered.length, detections: page });
});

api.post('/detections', requireAuth, (req, res) => {
  const cam = cameras.get(req.body?.camera_id);
  if (!cam) return res.status(404).json({ detail: 'Camera not found' });
  const d = ingestDetection(cam, req.body || {});
  return res.status(201).json(detectionOut(d));
});

api.patch('/detections/:detectionId', requireAuth, (req, res) => {
  const d = detections.find((x) => x.id === req.params.detectionId);
  if (!d) return res.status(404).json({ detail: 'Detection not found' });
  const body = req.body || {};
  let changed = false;

  if ('is_false_alarm' in body) {
    changed = true;
    d.is_false_alarm = Boolean(body.is_false_alarm);
    if (d.is_false_alarm) {
      for (const a of alerts) {
        if (a.detection_id === d.id && !a.resolved) {
          resolveAlert(a, req.principal.name);
        }
      }
    }
  }
  if ('corrected_objects' in body) {
    changed = true;
    const cleaned = (Array.isArray(body.corrected_objects) ? body.corrected_objects : [])
      .map((s) => String(s).trim())
      .filter(Boolean);
    d.corrected_objects = cleaned.length ? cleaned : null;
  }
  if ('confirmed' in body && !body.confirmed) {
    d.reviewed_at = null;
  } else if (changed || 'confirmed' in body) {
    d.reviewed_at = d.reviewed_at || new Date();
  }
  return res.json(detectionOut(d));
});

// Alerts
api.get('/alerts', requireAuth, (req, res) => {
  const { resolved, camera_id } = req.query;
  const limit = Math.min(1000, Math.max(1, Number(req.query.limit || 100)));
  const rows = alerts
    .filter((a) => {
      if (resolved === 'true' && !a.resolved) return false;
      if (resolved === 'false' && a.resolved) return false;
      if (camera_id && a.camera_id !== camera_id) return false;
      return true;
    })
    .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
    .slice(0, limit);
  return res.json(rows.map(alertOut));
});

api.post('/alerts/resolve-stale', requireAuth, (req, res) => {
  const olderThan = Number(req.body?.older_than_hours ?? 24);
  const cutoff = Date.now() - olderThan * 3600 * 1000;
  let resolvedCount = 0;
  for (const a of alerts) {
    if (a.resolved) continue;
    const seen = (a.last_seen_at || a.created_at).getTime();
    if (seen < cutoff) {
      resolveAlert(a, req.principal.name);
      resolvedCount++;
    }
  }
  return res.json({ resolved: resolvedCount });
});

api.post('/alerts/:alertId/acknowledge', requireAuth, (req, res) => {
  const a = alerts.find((x) => x.id === req.params.alertId);
  if (!a) return res.status(404).json({ detail: 'Alert not found' });
  if (!a.acknowledged) {
    a.acknowledged = true;
    a.acknowledged_at = new Date();
    a.acknowledged_by = req.principal.name;
  }
  return res.json(alertOut(a));
});

api.post('/alerts/:alertId/resolve', requireAuth, (req, res) => {
  const a = alerts.find((x) => x.id === req.params.alertId);
  if (!a) return res.status(404).json({ detail: 'Alert not found' });
  if (!a.resolved) resolveAlert(a, req.principal.name);
  return res.json(alertOut(a));
});

// Settings & trigger
api.get('/settings', requireAuth, (_req, res) => {
  return res.json(analyzerState());
});

api.patch('/settings', requireAuth, (req, res) => {
  const body = req.body || {};
  const next = { ...analyzerSettings };
  if (typeof body.interval_sec === 'number') next.interval_sec = body.interval_sec;
  if (typeof body.conf_thresh === 'number') next.conf_thresh = body.conf_thresh;
  if (typeof body.heavy_traffic_min === 'number') next.heavy_traffic_min = body.heavy_traffic_min;
  if (typeof body.traffic_jam_min === 'number') next.traffic_jam_min = body.traffic_jam_min;
  if (typeof body.paused === 'boolean') next.paused = body.paused;

  if (next.traffic_jam_min <= next.heavy_traffic_min) {
    return res.status(422).json({ detail: 'traffic_jam_min must be greater than heavy_traffic_min' });
  }
  Object.assign(analyzerSettings, next);
  return res.json(analyzerState());
});

api.post('/settings/trigger', requireAuth, (_req, res) => {
  analyzerSettings.trigger_at = new Date();
  for (const cam of cameras.values()) {
    if (!cam.is_active) continue;
    const count = Math.max(4, Math.round(12 + Math.random() * 24));
    const level =
      count >= analyzerSettings.traffic_jam_min
        ? 'red'
        : count >= analyzerSettings.heavy_traffic_min
          ? 'yellow'
          : 'green';
    const cars = Math.round(count * 0.72);
    const trucks = Math.max(0, count - cars);
    const frameFile = [...frameThumbSources.entries()].find(([, u]) => u === cam.thumb_url)?.[0] || null;
    ingestDetection(cam, {
      alert_level: level,
      objects: ['white car', 'silver car', 'gray truck'],
      anomalies: level === 'red' ? ['traffic_jam'] : level === 'yellow' ? ['heavy_traffic'] : [],
      reasoning: `${count} vehicles (${level === 'red' ? 'traffic jam' : level === 'yellow' ? 'heavy traffic' : 'normal flow'}) | ${cars}× car, ${trucks}× truck`,
      vehicle_count: count,
      processing_time_ms: 18 + Math.floor(Math.random() * 12),
      frame_url: frameFile,
    });
  }
  return res.json(analyzerState());
});

// Stats & time series
api.get('/stats', requireAuth, (req, res) => {
  const hours = Math.min(24 * 90, Math.max(1, Number(req.query.hours || 24)));
  const nowMs = Date.now();
  const sinceMs = nowMs - hours * 3600 * 1000;
  const allCams = [...cameras.values()];
  const recentDets = detections.filter((d) => d.created_at.getTime() >= sinceMs);
  const recentAlerts = alerts.filter((a) => a.created_at.getTime() >= sinceMs);

  return res.json({
    period_hours: hours,
    total_cameras: allCams.length,
    active_cameras: allCams.filter((c) => c.is_active).length,
    online_cameras: allCams.filter((c) => cameraStatus(c, nowMs) === 'online').length,
    detections: recentDets.length,
    alerts: recentAlerts.length,
    critical_alerts: recentAlerts.filter((a) => a.alert_level === 'red').length,
    open_alerts: alerts.filter((a) => !a.resolved).length,
    false_alarms: recentDets.filter((d) => d.is_false_alarm).length,
    reviewed: recentDets.filter((d) => Boolean(d.reviewed_at)).length,
    confirmed: recentDets.filter(
      (d) => Boolean(d.reviewed_at) && !d.is_false_alarm && !d.corrected_objects,
    ).length,
  });
});

api.get('/stats/series', requireAuth, (req, res) => {
  const hours = Math.min(24 * 14, Math.max(1, Number(req.query.hours || 24)));
  const bucketMin = Math.min(1440, Math.max(5, Number(req.query.bucket_min || 60)));
  const cameraId = req.query.camera_id || null;

  const nowMs = Date.now();
  const stepMs = bucketMin * 60 * 1000;
  const startMs = Math.floor((nowMs - hours * 3600 * 1000) / stepMs) * stepMs;
  const n = Math.floor((nowMs - startMs) / stepMs) + 1;
  const buckets = Array.from({ length: n }, () => ({ det: 0, alerts: 0, veh: [] }));

  for (const d of detections) {
    if (cameraId && d.camera_id !== cameraId) continue;
    const t = d.created_at.getTime();
    if (t < startMs) continue;
    const idx = Math.min(n - 1, Math.floor((t - startMs) / stepMs));
    buckets[idx].det += 1;
    if (d.alert_level !== 'green') buckets[idx].alerts += 1;
    if (d.vehicle_count != null) buckets[idx].veh.push(d.vehicle_count);
  }

  return res.json(
    buckets.map((b, i) => ({
      t: new Date(startMs + i * stepMs).toISOString(),
      detections: b.det,
      alerts: b.alerts,
      avg_vehicles: b.veh.length
        ? Math.round((b.veh.reduce((s, v) => s + v, 0) / b.veh.length) * 10) / 10
        : null,
      max_vehicles: b.veh.length ? Math.max(...b.veh) : null,
    })),
  );
});

// Frame thumbnails (proxies real Caltrans still when available, with SVG fallback)
api.get('/frames/:name', requireAuth, async (req, res) => {
  const name = req.params.name;
  if (!/^[\w.-]+\.jpg$/i.test(name)) {
    return res.status(400).json({ detail: 'Bad frame name' });
  }
  const remote = frameThumbSources.get(name);
  if (remote) {
    try {
      const bustUrl = `${remote}${remote.includes('?') ? '&' : '?'}t=${Date.now()}`;
      const r = await fetchWithTimeout(bustUrl, 4000);
      if (r.ok) {
        const buf = Buffer.from(await r.arrayBuffer());
        res.set('Content-Type', r.headers.get('content-type') || 'image/jpeg');
        res.set('Cache-Control', 'no-store, max-age=0');
        return res.send(buf);
      }
    } catch {
      // fall through to generated preview frame
    }
  }

  const label = name.replace(/\.jpg$/i, '').toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
    <rect width="640" height="360" fill="#11161d"/>
    <path d="M0 240 L640 240 L640 360 L0 360 Z" fill="#1b232e"/>
    <line x1="180" y1="360" x2="290" y2="240" stroke="#475569" stroke-width="3" stroke-dasharray="14 12"/>
    <line x1="460" y1="360" x2="350" y2="240" stroke="#475569" stroke-width="3" stroke-dasharray="14 12"/>
    <rect x="210" y="255" width="72" height="44" rx="4" fill="none" stroke="#38bdf8" stroke-width="2"/>
    <text x="214" y="250" fill="#38bdf8" font-family="monospace" font-size="12">car 92%</text>
    <rect x="358" y="246" width="88" height="52" rx="4" fill="none" stroke="#22c55e" stroke-width="2"/>
    <text x="362" y="241" fill="#22c55e" font-family="monospace" font-size="12">truck 88%</text>
    <text x="20" y="34" fill="#cbd5e1" font-family="monospace" font-size="14">${label}</text>
  </svg>`;
  res.set('Content-Type', 'image/svg+xml');
  res.set('Cache-Control', 'private, max-age=60');
  return res.send(svg);
});

// API Keys (Enterprise machine credentials)
api.get('/keys', requireAuth, (_req, res) => {
  const list = [...apiKeys.values()]
    .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
    .map((k) => ({
      id: k.id,
      name: k.name,
      prefix: k.prefix,
      role: k.role,
      created_at: iso(k.created_at),
      last_used_at: k.last_used_at ? iso(k.last_used_at) : null,
    }));
  return res.json(list);
});

api.post('/keys', requireAuth, (req, res) => {
  const name = String(req.body?.name || '').trim();
  const role = req.body?.role === 'admin' ? 'admin' : 'device';
  if (name.length < 2 || name.length > 80) {
    return res.status(422).json({ detail: 'Key name must be between 2 and 80 characters' });
  }
  const secret = `dn_${role === 'admin' ? 'adm' : 'dev'}_${crypto.randomBytes(18).toString('hex')}`;
  const now = new Date();
  const entry = {
    id: uid(),
    name,
    prefix: secret.slice(0, 14),
    role,
    hash: sha256(secret),
    created_at: now,
    last_used_at: null,
  };
  apiKeys.set(entry.id, entry);
  return res.status(201).json({
    id: entry.id,
    name: entry.name,
    prefix: entry.prefix,
    role: entry.role,
    secret,
    created_at: iso(entry.created_at),
    last_used_at: null,
  });
});

api.delete('/keys/:keyId', requireAuth, (req, res) => {
  if (!apiKeys.has(req.params.keyId)) {
    return res.status(404).json({ detail: 'API key not found' });
  }
  apiKeys.delete(req.params.keyId);
  return res.status(204).end();
});

// Enterprise Support Tickets
api.get('/support/tickets', requireAuth, (_req, res) => {
  return res.json(
    supportTickets
      .slice()
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
      .map((t) => ({ ...t, created_at: iso(t.created_at) })),
  );
});

api.post('/support/tickets', requireAuth, (req, res) => {
  const subject = String(req.body?.subject || '').trim();
  const details = String(req.body?.details || '').trim();
  const category = String(req.body?.category || 'Streams & ingestion').trim();
  const priority = ['Standard', 'High', 'Urgent'].includes(req.body?.priority)
    ? req.body.priority
    : 'Standard';
  const cameraId = req.body?.camera_id ? String(req.body.camera_id) : null;
  if (subject.length < 3 || details.length < 10) {
    return res.status(422).json({ detail: 'Provide a subject and at least 10 characters of detail' });
  }
  const cam = cameraId ? cameras.get(cameraId) : null;
  const ticket = {
    id: `DN-${1040 + supportTickets.length + 1}`,
    subject,
    details,
    category,
    priority,
    camera_id: cam ? cam.id : null,
    camera_name: cam ? cam.name : null,
    submitted_by: req.principal.name,
    status: 'Open',
    created_at: new Date(),
  };
  supportTickets.push(ticket);
  return res.status(201).json({ ...ticket, created_at: iso(ticket.created_at) });
});

app.use('/api/v1', api);

// Serve built React dashboard (single origin)
if (fs.existsSync(path.join(BUILD_DIR, 'index.html'))) {
  app.use(express.static(BUILD_DIR));
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ detail: 'Not found' });
    }
    res.set('Cache-Control', 'no-cache');
    return res.sendFile(path.join(BUILD_DIR, 'index.html'));
  });
} else {
  app.get('*', (_req, res) => {
    res.status(503).send('Dashboard build not found. Run `npm run build` first.');
  });
}

app.listen(PORT, HOST, () => {
  console.log(`Donut server listening on http://${HOST}:${PORT}`);
});
