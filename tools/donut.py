#!/usr/bin/env python3
"""
Camera Analytics — Control Panel
Manage and monitor all services: frontend, backend, edge analyzer, plus
hardware/inference diagnostics (CUDA, TensorRT, GPU, disk, etc.)

Usage:
    python donut.py status            # show everything
    python donut.py start <service>   # start a service
    python donut.py stop <service>    # stop a service
    python donut.py restart <service> # restart a service
    python donut.py start all         # start everything
    python donut.py stop all          # stop everything

Services: backend, frontend, analyzer
"""

import subprocess
import sys
import os
import socket
import json
import signal
import time
from pathlib import Path
from datetime import datetime

# ─────────────────────────────────────────────────────────────
# CONFIG — adjust paths/ports to your environment
# ─────────────────────────────────────────────────────────────
HOME = Path.home()
PROJECT_ROOT = HOME / "Donut"

SERVICES = {
    "backend": {
        "name": "Backend API (FastAPI)",
        "dir": PROJECT_ROOT / "backend",
        "cmd": ["python", "-m", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"],
        "port": 8000,
        "match": "uvicorn main:app",       # pgrep pattern
        "log": "/tmp/backend.log",
        "venv": PROJECT_ROOT / "backend-venv",
    },
    "frontend": {
        "name": "Frontend Dashboard (React)",
        "dir": PROJECT_ROOT / "camera-dashboard",
        "cmd": ["npm", "start"],
        "port": 3005,
        "match": "react-scripts start",
        "log": "/tmp/frontend.log",
        "venv": None,
    },
    "analyzer": {
        "name": "Edge Analyzer (YOLO)",
        "dir": PROJECT_ROOT,
        "cmd": ["python", "edge_analyzer.py"],
        "port": None,                       # no listening port
        "match": "edge_analyzer.py",
        "log": "/tmp/analyzer.log",
        "venv": PROJECT_ROOT / "camera-edge",
    },
}

# Remote backend to ping for reachability
CLOUD_API = "http://localhost:8000"

# ─────────────────────────────────────────────────────────────
# Colors
# ─────────────────────────────────────────────────────────────
class C:
    G = "\033[92m"   # green
    R = "\033[91m"   # red
    Y = "\033[93m"   # yellow
    B = "\033[94m"   # blue
    BOLD = "\033[1m"
    END = "\033[0m"

def ok(s):   return f"{C.G}{s}{C.END}"
def bad(s):  return f"{C.R}{s}{C.END}"
def warn(s): return f"{C.Y}{s}{C.END}"
def hdr(s):  return f"{C.BOLD}{C.B}{s}{C.END}"

# ─────────────────────────────────────────────────────────────
# Helpers
# ─────────────────────────────────────────────────────────────
def run(cmd, timeout=10):
    """Run a shell command, return (rc, stdout)."""
    try:
        r = subprocess.run(cmd, shell=isinstance(cmd, str), capture_output=True,
                           text=True, timeout=timeout)
        return r.returncode, (r.stdout + r.stderr).strip()
    except Exception as e:
        return 1, str(e)

def pids_for(pattern):
    """Return list of PIDs matching a pgrep pattern."""
    rc, out = run(["pgrep", "-f", pattern])
    return [int(p) for p in out.split()] if rc == 0 and out else []

def port_listening(port):
    """Check if a TCP port is being listened on locally."""
    if port is None:
        return None
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(1)
    try:
        return s.connect_ex(("127.0.0.1", port)) == 0
    finally:
        s.close()

# ─────────────────────────────────────────────────────────────
# Service control
# ─────────────────────────────────────────────────────────────
def svc_status(key):
    s = SERVICES[key]
    pids = pids_for(s["match"])
    running = len(pids) > 0
    listening = port_listening(s["port"]) if s["port"] else None
    return {
        "key": key, "name": s["name"], "running": running, "pids": pids,
        "port": s["port"], "listening": listening, "log": s["log"],
    }

def print_status_line(st):
    state = ok("● RUNNING") if st["running"] else bad("○ STOPPED")
    line = f"  {state}  {st['name']}"
    if st["pids"]:
        line += f"  (pid {','.join(map(str, st['pids']))})"
    if st["port"]:
        p = st["port"]
        if st["listening"]:
            line += "  " + ok(f"port {p} ↑")
        else:
            line += "  " + bad(f"port {p} ↓")
    print(line)
    if not st["running"] and Path(st["log"]).exists():
        # show last error line from log as a hint
        rc, out = run(["tail", "-n", "1", st["log"]])
        if out:
            print(f"      last log: {out[:100]}")

def svc_start(key):
    s = SERVICES[key]
    if pids_for(s["match"]):
        print(warn(f"  {s['name']} already running"))
        return
    if not Path(s["dir"]).exists():
        print(bad(f"  dir not found: {s['dir']}"))
        return

    # build command, activating venv if present
    if s["venv"]:
        py = Path(s["venv"]) / "bin" / "python"
        cmd = [str(py)] + s["cmd"][1:] if s["cmd"][0] == "python" else s["cmd"]
    else:
        cmd = s["cmd"]

    logf = open(s["log"], "a")
    logf.write(f"\n===== started {datetime.now()} =====\n")
    logf.flush()
    subprocess.Popen(cmd, cwd=str(s["dir"]), stdout=logf, stderr=logf,
                     start_new_session=True)
    time.sleep(2)
    if pids_for(s["match"]):
        print(ok(f"  ✓ started {s['name']}  (log: {s['log']})"))
    else:
        print(bad(f"  ✗ failed to start {s['name']} — check {s['log']}"))

def svc_stop(key):
    s = SERVICES[key]
    pids = pids_for(s["match"])
    if not pids:
        print(warn(f"  {s['name']} not running"))
        return
    for pid in pids:
        try:
            os.killpg(os.getpgid(pid), signal.SIGTERM)
        except Exception:
            try: os.kill(pid, signal.SIGTERM)
            except Exception: pass
    time.sleep(2)
    # force kill leftovers
    for pid in pids_for(s["match"]):
        try: os.kill(pid, signal.SIGKILL)
        except Exception: pass
    print(ok(f"  ✓ stopped {s['name']}"))

def svc_restart(key):
    svc_stop(key)
    time.sleep(1)
    svc_start(key)

# ─────────────────────────────────────────────────────────────
# Diagnostics
# ─────────────────────────────────────────────────────────────
def cuda_info():
    print(hdr("\n── GPU / CUDA / Inference ──"))
    code = (
        "import torch;"
        "cuda=torch.cuda.is_available();"
        "print('cuda', cuda);"
        "print('device', torch.cuda.get_device_name(0) if cuda else 'CPU');"
        "print('torch', torch.__version__)"
    )
    rc, out = run([sys.executable, "-c", code])
    info = dict(l.split(" ", 1) for l in out.splitlines() if " " in l) if rc == 0 else {}
    if info.get("cuda") == "True":
        print(f"  {ok('● CUDA available')}  device: {info.get('device','?')}")
    else:
        print(f"  {bad('○ CUDA not available (CPU only)')}")
    if "torch" in info:
        print(f"  torch: {info['torch']}")

    # TensorRT
    rc, out = run([sys.executable, "-c", "import tensorrt; print(tensorrt.__version__)"])
    print(f"  TensorRT: {ok(out) if rc == 0 else bad('not found')}")

    # numpy (the gotcha)
    rc, out = run([sys.executable, "-c", "import numpy; print(numpy.__version__)"])
    if rc == 0:
        flag = ok(out) if out.startswith("1.") else warn(out + " (want <2 for torch)")
        print(f"  numpy: {flag}")

    # ultralytics + model files
    rc, out = run([sys.executable, "-c", "import ultralytics; print(ultralytics.__version__)"])
    print(f"  ultralytics: {ok(out) if rc == 0 else bad('not found')}")
    for m in ["yolo11n.pt", "yolo11n.engine", "yolo11n.onnx"]:
        p = PROJECT_ROOT / m
        if p.exists():
            sz = p.stat().st_size / 1e6
            tag = ok("(TensorRT ✓)") if m.endswith(".engine") else ""
            print(f"  model: {m}  {sz:.1f}MB {tag}")

def gpu_stats():
    """Jetson GPU/thermal via tegrastats (one sample)."""
    print(hdr("\n── Jetson Live Stats ──"))
    rc, out = run("timeout 2 tegrastats", timeout=4)
    if rc == 0 and out:
        # tegrastats prints one line per sample
        line = out.splitlines()[0]
        print(f"  {line[:120]}")
    else:
        print(warn("  tegrastats unavailable (not a Jetson, or needs sudo)"))

def system_info():
    print(hdr("\n── System ──"))
    # JetPack / L4T
    rel = Path("/etc/nv_tegra_release")
    if rel.exists():
        print(f"  L4T: {rel.read_text().splitlines()[0][:80]}")
    # disk
    rc, out = run(["df", "-h", "/"])
    if rc == 0:
        print("  disk: " + out.splitlines()[-1])
    # memory
    rc, out = run(["free", "-h"])
    if rc == 0:
        for l in out.splitlines():
            if l.startswith("Mem"):
                print("  mem:  " + l)
    # load
    try:
        print(f"  load: {os.getloadavg()}")
    except Exception:
        pass

def cloud_check():
    print(hdr("\n── Cloud Backend ──"))
    rc, out = run(["curl", "-s", "-m", "5", f"{CLOUD_API}/health"])
    if rc == 0 and "ok" in out:
        print(f"  {ok('● reachable')}  {CLOUD_API}")
    else:
        print(f"  {bad('○ unreachable')}  {CLOUD_API}")

# ─────────────────────────────────────────────────────────────
# Main
# ─────────────────────────────────────────────────────────────
def full_status():
    print(hdr("\n══ CAMERA ANALYTICS — STATUS ══"))
    print(hdr("\n── Local Services ──"))
    for key in SERVICES:
        print_status_line(svc_status(key))
    cloud_check()
    cuda_info()
    gpu_stats()
    system_info()
    print()

def main():
    args = sys.argv[1:]
    if not args or args[0] == "status":
        full_status()
        return

    action = args[0]
    target = args[1] if len(args) > 1 else None

    if action not in ("start", "stop", "restart"):
        print(__doc__)
        return
    if not target:
        print(bad(f"specify a service or 'all': {', '.join(SERVICES)}"))
        return

    targets = list(SERVICES) if target == "all" else [target]
    for t in targets:
        if t not in SERVICES:
            print(bad(f"unknown service: {t}"))
            continue
        if action == "start":   svc_start(t)
        elif action == "stop":  svc_stop(t)
        elif action == "restart": svc_restart(t)

    print()
    print(hdr("Current status:"))
    for t in targets:
        print_status_line(svc_status(t))

if __name__ == "__main__":
    main()

