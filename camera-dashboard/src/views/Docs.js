import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

const SECTIONS = [
  { id: 'quickstart', title: 'Quickstart' },
  { id: 'architecture', title: 'Architecture and edge nodes' },
  { id: 'probing', title: 'Stream probing and ingestion' },
  { id: 'alerts', title: 'Alert rules and deduplication' },
  { id: 'review', title: 'Review data flywheel' },
  { id: 'security', title: 'Authentication and security' },
];

function CodeSnippet({ title, code }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div className="code-block">
      <div className="code-head">
        <span>{title}</span>
        <button type="button" className="btn btn-xs" onClick={handleCopy}>
          {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>{code}</pre>
    </div>
  );
}

export default function Docs() {
  const [active, setActive] = useState(SECTIONS[0].id);

  const jumpTo = (id) => {
    setActive(id);
    const el = document.getElementById(`doc-${id}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://donut.example.com';

  return (
    <div className="stack">
      <header className="hello">
        <div>
          <span className="hello-date">Technical documentation</span>
          <h1>Donut operator and platform handbook</h1>
          <p className="muted">
            End-to-end reference for connecting highway or RTSP camera fleets, configuring edge inference, and operating alert workflows.
          </p>
        </div>
        <div className="hello-actions">
          <a href="#/api" className="btn">Open API explorer</a>
          <a href="#/help" className="btn btn-primary">Troubleshooting and support</a>
        </div>
      </header>

      <div className="docs-layout">
        <nav className="docs-toc" aria-label="Documentation sections">
          <span className="docs-toc-title">On this page</span>
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              className={active === s.id ? 'on' : ''}
              onClick={() => jumpTo(s.id)}
            >
              {s.title}
            </button>
          ))}
        </nav>

        <article className="docs-article">
          <section id="doc-quickstart" className="docs-section">
            <h2>1. Quickstart</h2>
            <p>
              Donut monitors traffic camera streams, counts vehicles on the edge, surfaces congestion incidents, and turns operator verifications into labeled training data.
            </p>
            <ol>
              <li>
                <strong>Sign in with Google:</strong> Operator sessions authenticate via Google Sign-In. Every browser request carries a verified session credential and ID token.
              </li>
              <li>
                <strong>Connect cameras:</strong> Open <a href="#/cameras">Cameras</a> to add streams from the Fresno County Caltrans catalog or register a custom RTSP or HLS URL.
              </li>
              <li>
                <strong>Verify stream health:</strong> Expand any camera row and run a probe check to confirm HTTP/RTSP reachability, resolution, and segment latency before enabling alerts.
              </li>
              <li>
                <strong>Tune analyzer thresholds:</strong> Open <strong>Analyzer settings</strong> from the sidebar footer to set vehicle thresholds for heavy traffic and traffic jams, confidence cutoff, and capture interval.
              </li>
            </ol>

            <aside className="callout-dashed" aria-label="Built versus planned platform capabilities">
              <div className="callout-head">
                <span className="callout-label">BUILT VS PLANNED</span>
                <span className="muted small mono">Donut Platform Scope</span>
              </div>
              <div className="callout-grid">
                <div className="callout-col">
                  <h3>Built and live today</h3>
                  <ul className="callout-list">
                    <li>Direct HLS, same-origin server relay, and 30 fps motion fallback playback</li>
                    <li>In-browser TensorFlow.js COCO-SSD bounding boxes and 60s DVR scrubbing</li>
                    <li>Multi-camera 1+3, 2x2, and 1x1 live wall with PNG snapshot export</li>
                    <li>Google Sign-In, scoped API keys, interactive Fresno schematic, and review queue</li>
                  </ul>
                </div>
                <div className="callout-col">
                  <h3>Planned next</h3>
                  <ul className="callout-list">
                    <li>Multi-node Jetson TensorRT fleet auto-enrollment and model push</li>
                    <li>Automated license-plate and face privacy redaction at the edge</li>
                    <li>Signed webhook dispatchers for Slack, PagerDuty, and TMC incident feeds</li>
                    <li>Long-term BigQuery / Parquet traffic volume exports</li>
                  </ul>
                </div>
              </div>
            </aside>
          </section>

          <section id="doc-architecture" className="docs-section">
            <h2>2. Architecture and edge nodes</h2>
            <p>
              Donut separates high-throughput video decoding on edge hardware from centralized fleet state and operator review.
            </p>
            <ul>
              <li>
                <strong>Edge analyzer (NVIDIA Jetson / GPU worker):</strong> Pulls frames from active cameras via OpenCV or FFmpeg, runs YOLO11n TensorRT inference, classifies vehicle counts and colors, and posts structured payloads to <code>POST /api/v1/detections</code> using a scoped <code>device</code> API key.
              </li>
              <li>
                <strong>Live WebRTC relay (go2rtc):</strong> For local RTSP bench cameras, go2rtc negotiates single-offer WebRTC sessions via <code>POST /api/v1/cameras/:id/live</code> so browsers receive sub-second video alongside real-time bounding boxes from <code>GET /api/v1/cameras/:id/now</code>.
              </li>
              <li>
                <strong>Control plane API:</strong> Serves the workspace UI, persists camera registry, detections, alerts, analyzer settings, and SHA-256 hashed machine credentials.
              </li>
            </ul>
            <CodeSnippet
              title="Edge node environment variables"
              code={[
                `DONUT_API_URL="${origin}/api/v1"`,
                'DONUT_API_KEY="dn_dev_your_generated_device_key"',
                'DONUT_INTERVAL_SEC="30"',
                'DONUT_CONF_THRESH="0.35"',
              ].join('\n')}
            />
          </section>

          <section id="doc-probing" className="docs-section">
            <h2>3. Stream probing and ingestion</h2>
            <p>
              Before adding a stream or diagnosing an offline camera, <code>POST /api/v1/cameras/probe</code> performs protocol-specific checks without blocking the capture pipeline.
            </p>
            <h3>HLS playlists (.m3u8)</h3>
            <p>
              Donut parses master and media playlists to extract the reported resolution (<code>RESOLUTION=WxH</code>) and segment duration (<code>#EXT-X-TARGETDURATION</code>). Because HLS players buffer completed segments, typical playback delay is estimated at 3x target duration, with a minimum floor of 1x target duration.
            </p>
            <h3>RTSP endpoints (rtsp://)</h3>
            <p>
              Donut opens a short TCP socket to the host and port and issues an <code>OPTIONS</code> handshake. Status codes <code>200</code> or <code>401</code> confirm the camera is reachable; <code>401</code> indicates credentials must be embedded in the RTSP URL.
            </p>
            <h3>Freshness verdicts</h3>
            <ul>
              <li><strong>Live:</strong> Stream responds cleanly within normal latency and snapshot <code>Last-Modified</code> is recent.</li>
              <li><strong>Stale:</strong> Stream responds, but response time exceeds 2,000 ms or the accompanying still image has not refreshed recently.</li>
              <li><strong>Offline:</strong> Connection timed out, refused, or returned an HTTP 4xx/5xx error.</li>
            </ul>
          </section>

          <section id="doc-alerts" className="docs-section">
            <h2>4. Alert rules and deduplication</h2>
            <p>
              Every incoming detection is evaluated against the workspace analyzer thresholds configured in <strong>Analyzer settings</strong>:
            </p>
            <ul>
              <li><strong>Normal (green):</strong> Vehicle count is below <code>heavy_traffic_min</code> and no anomalies are reported.</li>
              <li><strong>Heavy traffic (yellow):</strong> Vehicle count is greater than or equal to <code>heavy_traffic_min</code> and below <code>traffic_jam_min</code>.</li>
              <li><strong>Traffic jam (red):</strong> Vehicle count reaches or exceeds <code>traffic_jam_min</code>, or an explicit anomaly is flagged.</li>
            </ul>
            <h3>10-minute alert folding</h3>
            <p>
              To prevent alert fatigue during sustained rush-hour congestion, Donut checks for an existing open alert on the same camera created within the past 10 minutes. Instead of opening duplicate rows, the active alert updates its message, timestamp, and severity in place. Operators can clear aged incidents with <code>POST /api/v1/alerts/resolve-stale</code> or resolve individual rows in <a href="#/alerts">Alerts</a>.
            </p>
          </section>

          <section id="doc-review" className="docs-section">
            <h2>5. Review data flywheel</h2>
            <p>
              Flagged detections appear in <a href="#/review">Review</a> with their captured frame, detected labels, and model reasoning. Every operator action updates the detection record via <code>PATCH /api/v1/detections/:id</code>:
            </p>
            <ul>
              <li><strong>Yes, correct:</strong> Marks <code>confirmed = true</code> and stamps <code>reviewed_at</code> so the frame can be exported as verified ground truth.</li>
              <li><strong>No, false alarm:</strong> Marks <code>is_false_alarm = true</code> and automatically resolves any linked open alert so the incident queue stays clean.</li>
              <li><strong>Fix the labels instead:</strong> Saves operator-entered <code>corrected_objects</code> alongside original model predictions for targeted retraining.</li>
            </ul>
            <CodeSnippet
              title="Patch a detection verdict via API"
              code={[
                `curl -X PATCH "${origin}/api/v1/detections/<detection_id>" \\`,
                '  -H "X-API-Key: $DONUT_API_KEY" \\',
                '  -H "Content-Type: application/json" \\',
                '  -d \'{"confirmed": true, "corrected_objects": ["white sedan", "blue pickup"]}\'',
              ].join('\n')}
            />
          </section>

          <section id="doc-security" className="docs-section">
            <h2>6. Authentication and security</h2>
            <p>
              Donut uses two distinct authentication tracks so browser operators and headless edge devices follow least privilege:
            </p>
            <ul>
              <li>
                <strong>Browser operators:</strong> Authenticate with Google Sign-In via Firebase Authentication. Donut requests standard identity profile claims only (no Gmail, Drive, or Calendar scopes).
              </li>
              <li>
                <strong>Edge nodes and automation:</strong> Authenticate via <code>X-API-Key</code> headers issued in the <a href="#/api">API</a> view. Keys are generated with 144 bits of entropy, stored solely as SHA-256 digests, and scoped to either <code>device</code> or <code>admin</code> roles.
              </li>
              <li>
                <strong>Owner-isolated support records:</strong> Support tickets submitted through <a href="#/help">Help</a> are persisted in Cloud Firestore under strict security rules that enforce verified Google sign-in, schema validation, and owner-only visibility.
              </li>
            </ul>
          </section>
        </article>
      </div>
    </div>
  );
}
