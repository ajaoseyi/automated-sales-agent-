#!/usr/bin/env bash
# Page renderer for "Fill from website": headless Chrome for sites built with
# JavaScript (React, Vite, Lovable…), whose plain HTML is an empty shell.
# Idempotent: safe to re-run. The code ships with the worker (render.mjs).
#
# Usage (as root on the VPS):  sudo bash 40-render-service.sh
#
# Runs as its own user with its own memory cap and none of the app's secrets,
# so Chrome can't take the web app down or read app.env. Chrome's own sandbox
# stays on (setuid helper), which is why NoNewPrivileges is not set here.
# The web app finds it through WEBSITE_RENDER_URL in /etc/sales-agent/app.env.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run as root"; exit 1; }

RENDER_USER=sarender
BASE=/opt/sales-agent
PORT=${SA_RENDER_PORT:-3210}
ENV_FILE=/etc/sales-agent/app.env
NODE=$(command -v node || true)
[[ -n $NODE ]] || { echo "node not installed"; exit 1; }
CHROME=$(ls /opt/google/chrome/chrome /usr/bin/chromium-browser /usr/bin/chromium 2>/dev/null | head -1 || true)
[[ -n $CHROME ]] || { echo "install Chrome first (google-chrome-stable)"; exit 1; }

id "$RENDER_USER" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$RENDER_USER"

cat > /etc/systemd/system/sales-agent-render.service <<UNIT
[Unit]
Description=Sales agent page renderer (headless Chrome for Fill from website)
After=network-online.target
Wants=network-online.target

[Service]
User=$RENDER_USER
Group=$RENDER_USER
Environment=NODE_ENV=production
Environment=RENDER_PORT=$PORT
Environment=CHROME_PATH=$CHROME
Restart=always
RestartSec=5
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
# One Chrome page peaks around 250 MB; past this only Chrome dies, not the app.
MemoryHigh=300M
MemoryMax=380M
CPUQuota=100%
TasksMax=200
WorkingDirectory=$BASE/current/worker
ExecStart=$NODE --enable-source-maps --max-old-space-size=64 render.mjs

[Install]
WantedBy=multi-user.target
UNIT

if [[ -f $ENV_FILE ]] && ! grep -q '^WEBSITE_RENDER_URL=' "$ENV_FILE"; then
  echo "WEBSITE_RENDER_URL=http://127.0.0.1:$PORT" >> "$ENV_FILE"
  echo "Added WEBSITE_RENDER_URL to $ENV_FILE (restart sales-agent-web to pick it up)."
fi

systemctl daemon-reload
systemctl enable sales-agent-render.service >/dev/null
[[ -f $BASE/current/worker/render.mjs ]] && systemctl restart sales-agent-render.service
echo "sales-agent-render installed on 127.0.0.1:$PORT (chrome: $CHROME)."
