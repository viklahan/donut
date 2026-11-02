#!/usr/bin/env bash
# Install/refresh the systemd units. Run with: sudo deploy/install.sh
#
# Change vs. the previous setup: the API now serves the *built* dashboard on :8000,
# so the React dev server (donut-dashboard, :3005) is no longer needed in production.
set -euo pipefail
cd "$(dirname "$0")/.."

sudo -u jno bash -c 'cd camera-dashboard && npm run build'
install -m 644 deploy/systemd/donut-api.service      /etc/systemd/system/
install -m 644 deploy/systemd/donut-analyzer.service /etc/systemd/system/
install -m 644 deploy/systemd/donut-live.service     /etc/systemd/system/
rm -rf /etc/systemd/system/donut-analyzer.service.d   # old EnvironmentFile drop-in, now in the unit
systemctl daemon-reload
systemctl disable --now donut-dashboard || true
pkill -x go2rtc || true   # a hand-started relay would hold the ports
systemctl enable donut-api donut-analyzer donut-live
systemctl restart donut-api donut-analyzer donut-live
systemctl --no-pager status donut-api donut-analyzer donut-live | grep -E "●|Active"
echo "Dashboard: http://$(hostname -I | awk '{print $1}'):8000"
