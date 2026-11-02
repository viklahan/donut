#!/usr/bin/env python3
"""Entry point kept for the existing systemd unit. The code lives in edge/donut_edge/."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "edge"))

from donut_edge.runner import main  # noqa: E402

if __name__ == "__main__":
    main()
