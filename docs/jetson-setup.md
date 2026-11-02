# Camera Analytics on Jetson Orin Nano — Deployment Guide

> Edge AI box: capture camera frames, run inference **locally on the Jetson GPU** (zero per-frame cost), POST results to the cloud API for storage + dashboard.

---

## Context for Claude Code

This continues an existing project. The cloud backend is **already built and working**:

- **Backend API:** FastAPI on Jetson at `http://192.168.50.204:8000`
- **Database:** PostgreSQL 18 (`camera_analytics`, user `analytics_user`)
- **Existing endpoints:** `/health`, `/cameras`, `/detections` (POST accepts JSON body), `/alerts`, `/stats` — all require `X-API-Key` header except `/health`
- **Admin API key:** `<DEVICE_API_KEY>`
- **Test camera ID:** `b461eff4-92db-40b9-8f3c-adf572616afb` (CA DOT traffic cam)

**The job on the Jetson:** replace the old cloud analyzer (which called the paid Anthropic API) with a **local model running on the Jetson GPU**, then POST detections to the same `/detections` endpoint. No code change needed on the backend.

The `/detections` endpoint expects this JSON body:
```json
{
  "camera_id": "b461eff4-92db-40b9-8f3c-adf572616afb",
  "alert_level": "green|yellow|red",
  "reasoning": "text description",
  "processing_time_ms": 1234,
  "objects": ["car", "truck"],
  "anomalies": []
}
```

---

## Phase 0 — Inventory what's on the Jetson FIRST

Before installing anything, run these and record outputs. Jetson setups break on version mismatches, so this is critical:

```bash
# Board + L4T/JetPack version — THE most important fact
cat /etc/nv_tegra_release
head -2 /etc/os-release

# CUDA present?
nvcc --version 2>/dev/null || echo "no nvcc on PATH"

# GPU stats tool (Jetson uses jtop, not nvidia-smi)
sudo pip3 install -U jetson-stats 2>/dev/null; jtop 2>/dev/null || echo "install jetson-stats"

# Existing AI stack?
pip list 2>/dev/null | grep -iE "torch|ultralytics|tensorrt|onnx|opencv|tritonclient"

# Docker + jetson-containers?
docker --version 2>/dev/null || echo "no docker"
ls ~/jetson-containers 2>/dev/null && echo "jetson-containers present" || echo "no jetson-containers"

# Ollama?
ollama --version 2>/dev/null || echo "no ollama"

# Resources
df -h /
free -h
```

**Decision tree from the output:**
- JetPack 5.x → CUDA 11.4, TensorRT 8.x, Python 3.8
- JetPack 6.x → CUDA 12.x, TensorRT 10.x, Python 3.10
- Match all installs to the JetPack version. Mismatched CUDA/torch wheels are the #1 failure.

---

## Phase 1 — Pick the inference approach

Three viable paths. **YOLO is recommended for v1** (fastest, lightest, most reliable on Jetson).

### Option A — YOLO (object detection) ★ RECOMMENDED FIRST
Best when the need is "what objects, where, how many." Runs 30+ FPS on Orin with TensorRT.

- Model: YOLO11 (or YOLOv8) from Ultralytics
- Detects: person, car, truck, bus, bicycle, etc. (80 COCO classes out of the box)
- Maps cleanly to traffic monitoring: count vehicles, detect stopped cars, pedestrians on highway

### Option B — VLM (scene reasoning) via Ollama
Best when you need natural-language understanding ("is there an accident, hazard, unusual activity").

- Model: `moondream` (light, ~1.7GB) or `qwen2.5-vl` (heavier, better)
- Slower than YOLO but gives reasoning, not just boxes

### Option C — Hybrid (the production pattern)
YOLO runs every frame (cheap, fast filter). When YOLO flags something interesting (e.g., person on highway, stopped vehicle), escalate that frame to the VLM for reasoning. Best accuracy-per-compute.

---

## Phase 2 — Setup: YOLO path (recommended)

### 2.1 System deps
```bash
sudo apt update
sudo apt install -y python3-pip python3-venv libopenblas-base libopenmpi-dev ffmpeg
```

### 2.2 Project dir + venv
```bash
mkdir -p ~/camera-edge && cd ~/camera-edge
python3 -m venv venv
source venv/bin/activate
pip install --upgrade pip
```

### 2.3 Install PyTorch for Jetson (MUST match JetPack)
**Do NOT `pip install torch` — that pulls the x86 build with no CUDA.** Use NVIDIA's Jetson wheels:

- JetPack 6.x: get the wheel from https://developer.download.nvidia.com/compute/redist/jp/v6.0/pytorch/
- JetPack 5.x: https://developer.download.nvidia.com/compute/redist/jp/v5.1/pytorch/

```bash
# Example for JetPack 6.0 (verify exact filename from the index above)
wget https://developer.download.nvidia.com/compute/redist/jp/v60/pytorch/torch-2.3.0-cp310-cp310-linux_aarch64.whl
pip install torch-2.3.0-cp310-cp310-linux_aarch64.whl
```

Verify CUDA is seen:
```bash
python3 -c "import torch; print('CUDA:', torch.cuda.is_available(), torch.cuda.get_device_name(0))"
```
Must print `CUDA: True`. If False, the wrong wheel was installed — recheck JetPack version.

### 2.4 Install Ultralytics
```bash
pip install ultralytics
```

### 2.5 Quick test — detect on one traffic frame
```bash
python3 << 'PYEOF'
import cv2
from ultralytics import YOLO

# Grab one frame from the test camera
url = "https://wzmedia.dot.ca.gov/D6/5_Manning_Ave.stream/playlist.m3u8"
cap = cv2.VideoCapture(url); ok, frame = cap.read(); cap.release()
cv2.imwrite("frame.jpg", frame)
print("frame:", frame.shape if ok else "FAILED")

model = YOLO("yolo11n.pt")   # nano model, downloads once
results = model("frame.jpg")
for r in results:
    for b in r.boxes:
        print(model.names[int(b.cls)], round(float(b.conf), 2))
PYEOF
```

### 2.6 Optimize with TensorRT (big speedup on Jetson)
```bash
python3 -c "from ultralytics import YOLO; YOLO('yolo11n.pt').export(format='engine')"
# produces yolo11n.engine — use this for inference, much faster
```

---

## Phase 3 — Setup: VLM path (Ollama)

```bash
curl -fsSL https://ollama.com/install.sh | sh
ollama pull moondream          # or: ollama pull qwen2.5-vl

# test
ollama run moondream "Describe traffic and any anomalies" frame.jpg
```

Ollama serves an HTTP API on `localhost:11434` — the analyzer calls it locally, no internet/API cost.

---

## Phase 4 — The edge analyzer

Create `~/camera-edge/edge_analyzer.py`. This is the YOLO version that POSTs to the existing cloud API.

```python
import cv2, time, requests, logging
from ultralytics import YOLO

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("edge")

# ── config ──────────────────────────────────────────
API = "http://192.168.50.204:8000"
API_KEY = "<DEVICE_API_KEY>"
CAMERA_ID = "b461eff4-92db-40b9-8f3c-adf572616afb"
RTSP = "https://wzmedia.dot.ca.gov/D6/5_Manning_Ave.stream/playlist.m3u8"
INTERVAL = 60          # seconds between captures
MODEL_PATH = "yolo11n.engine"   # use .pt if TensorRT export not done

# Simple rule engine: which detections matter, and how alarming
VEHICLE = {"car", "truck", "bus", "motorcycle"}
HAZARD  = {"person"}   # person on a highway frame = noteworthy

model = YOLO(MODEL_PATH)

def grab(url):
    cap = cv2.VideoCapture(url)
    ok, frame = cap.read(); cap.release()
    return frame if ok else None

def analyze(frame):
    t = time.time()
    results = model(frame, verbose=False)
    objects, counts = [], {}
    for r in results:
        for b in r.boxes:
            name = model.names[int(b.cls)]
            if float(b.conf) < 0.35:
                continue
            objects.append(name)
            counts[name] = counts.get(name, 0) + 1

    anomalies = []
    level = "green"
    # example rules — tune to the use case
    if any(o in HAZARD for o in objects):
        anomalies.append("pedestrian detected in roadway view")
        level = "red"
    veh = sum(counts.get(v, 0) for v in VEHICLE)
    if veh >= 15:
        anomalies.append(f"heavy congestion: {veh} vehicles")
        level = "yellow" if level == "green" else level

    reasoning = f"{veh} vehicles detected; counts={counts}"
    return {
        "objects": list(set(objects)),
        "anomalies": anomalies,
        "alert_level": level,
        "reasoning": reasoning,
        "processing_time_ms": int((time.time() - t) * 1000),
    }

def post(d):
    try:
        r = requests.post(f"{API}/detections",
            json={"camera_id": CAMERA_ID, **d},
            headers={"X-API-Key": API_KEY}, timeout=15)
        log.info(f"-> API {r.status_code} {r.text[:80]}")
    except Exception as e:
        log.error(f"post failed: {e}")

log.info("edge analyzer started")
while True:
    try:
        f = grab(RTSP)
        if f is None:
            log.warning("no frame, retry 10s"); time.sleep(10); continue
        d = analyze(f)
        log.info(f"{d['alert_level']}: {d['reasoning'][:60]}")
        post(d)
        time.sleep(INTERVAL)
    except KeyboardInterrupt:
        break
    except Exception as e:
        log.error(e); time.sleep(5)
```

Run it:
```bash
cd ~/camera-edge && source venv/bin/activate
python3 edge_analyzer.py
```

Watch for `-> API 200`, then check the dashboard — detections flow in, **at zero per-frame cost.**

---

## Phase 5 — Hybrid (YOLO filter → VLM escalation), optional

When YOLO flags `level != green`, send that frame to local Ollama for a reasoned description before posting. Pseudocode to add in `analyze()`:

```python
import base64, requests as rq
def vlm_describe(frame):
    _, buf = cv2.imencode(".jpg", frame)
    b64 = base64.b64encode(buf).decode()
    r = rq.post("http://localhost:11434/api/generate", json={
        "model": "moondream",
        "prompt": "Describe the scene. Any accident, hazard, or unusual activity?",
        "images": [b64], "stream": False
    }, timeout=60)
    return r.json().get("response", "")
```
Call `vlm_describe(frame)` only on flagged frames → richer `reasoning`, still free.

---

## Phase 6 — Run as a service (survives reboot)

```bash
sudo tee /etc/systemd/system/edge-analyzer.service > /dev/null << 'EOF'
[Unit]
Description=Jetson Edge Camera Analyzer
After=network-online.target

[Service]
Type=simple
User=YOUR_USERNAME
WorkingDirectory=/home/YOUR_USERNAME/camera-edge
ExecStart=/home/YOUR_USERNAME/camera-edge/venv/bin/python3 edge_analyzer.py
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now edge-analyzer
sudo systemctl status edge-analyzer
journalctl -u edge-analyzer -f
```

### Max performance mode (Jetson)
```bash
sudo nvpmodel -m 0     # max power mode
sudo jetson_clocks     # lock clocks high
```

---

## Phase 7 — Multi-camera scaling

The edge box can handle several cameras. Two approaches:

1. **One Jetson, multiple streams (threaded):** loop over a list of `(camera_id, rtsp_url)` in threads, each running `analyze` then `post`. Orin Nano handles ~4–8 streams with YOLO nano at modest FPS.

2. **One Jetson per site:** for many cameras across locations, deploy a Jetson per site; each registers its cameras via `POST /cameras` and posts detections. This is the production model — central cloud dashboard, distributed edge inference.

To register a new camera from the Jetson:
```bash
curl -X POST "http://192.168.50.204:8000/cameras?name=site2_entrance&rtsp_url=rtsp://CAMERA_IP/stream&location=Site2" \
  -H "X-API-Key: <DEVICE_API_KEY>"
```
Copy the returned `id` into a new analyzer instance.

---

## Troubleshooting (Jetson-specific)

| Symptom | Cause | Fix |
|---|---|---|
| `torch.cuda.is_available()` = False | Wrong torch wheel (x86/CPU) | Reinstall the JetPack-matched aarch64 CUDA wheel |
| `Illegal instruction (core dumped)` on import numpy | numpy too new for JetPack Python | `pip install "numpy<2"` |
| OpenCV can't open RTSP | missing ffmpeg/gstreamer backend | `sudo apt install ffmpeg`; or use gstreamer pipeline string |
| Very slow inference | running .pt on CPU path | export to TensorRT `.engine`; ensure `nvpmodel -m 0` |
| Out of memory loading VLM | Orin Nano 4GB too small for big VLM | use YOLO or moondream, not qwen2.5-vl-7b |
| `No space left` during install | small partition / tmp | set `TMPDIR` to large disk; `--no-cache-dir` |

---

## Cost model (why edge wins)

| Approach | Per-frame cost | Notes |
|---|---|---|
| Cloud Anthropic API (Opus, 30s) | ~$0.03 | ~$86/day/camera — unsustainable |
| Cloud Anthropic (Haiku, 5min) | ~$0.002 | ~$0.58/day/camera |
| **Jetson local YOLO** | **$0.00** | only hardware + power (~15W) |
| **Jetson local VLM** | **$0.00** | slower but still free |

One Jetson (~$250–500 one-time) → unlimited free inference. At $2–5K/camera/mo retail, hardware pays for itself in days.

---

## Next steps checklist
- [ ] Run Phase 0 inventory, record JetPack version
- [ ] Install JetPack-matched PyTorch, verify CUDA True
- [ ] Install Ultralytics, run single-frame YOLO test
- [ ] Export TensorRT engine
- [ ] Run edge_analyzer.py, confirm `-> API 200`
- [ ] Verify detections appear on dashboard
- [ ] Install as systemd service
- [ ] (Optional) add VLM escalation for flagged frames
- [ ] (Optional) scale to multiple cameras/streams
```
