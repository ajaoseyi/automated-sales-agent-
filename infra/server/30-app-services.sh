#!/usr/bin/env bash
# Run the web app and the worker on the VPS as systemd services, so they keep
# running (and restart after crashes or reboots) without a laptop online.
# Idempotent: safe to re-run. Releases are shipped by `pnpm deploy` (scripts/deploy.sh).
#
# Usage (as root on the VPS):  sudo bash 30-app-services.sh
#
# Layout
#   /opt/sales-agent/releases/<id>/{web,worker}   unpacked builds (last 3 kept)
#   /opt/sales-agent/current -> releases/<id>     what the services run
#   /var/lib/sales-agent/storage                  encrypted uploads (STORAGE_DRIVER=local)
#   /etc/sales-agent/app.env                      secrets + config, root:salesagent 640
#
# Services: sales-agent-web (Next.js on 127.0.0.1:3200, behind nginx) and
# sales-agent-worker (pg-boss jobs). Logs: journalctl -u sales-agent-web -f
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run as root"; exit 1; }

APP_USER=salesagent
BASE=/opt/sales-agent
DATA=/var/lib/sales-agent
ENV_FILE=/etc/sales-agent/app.env
PORT=${SA_UPSTREAM_PORT:-3200}
NODE=$(command -v node || true)
[[ -n $NODE ]] || { echo "node not installed (need Node 22+)"; exit 1; }
"$NODE" -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' || { echo "need Node 22+, have $($NODE -v)"; exit 1; }

id "$APP_USER" >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin "$APP_USER"
install -d -o root -g root -m 755 "$BASE" "$BASE/releases"
install -d -o "$APP_USER" -g "$APP_USER" -m 700 "$DATA" "$DATA/storage"
install -d -o root -g root -m 755 /etc/sales-agent
if [[ -f $ENV_FILE ]]; then chown root:"$APP_USER" "$ENV_FILE"; chmod 640 "$ENV_FILE"; fi

# Shared hardening for both units.
read -r -d '' HARDEN <<EOF || true
User=$APP_USER
Group=$APP_USER
EnvironmentFile=$ENV_FILE
Environment=NODE_ENV=production
Environment=STORAGE_LOCAL_DIR=$DATA/storage
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA
# Shared 2 GB box: cap each process so a leak can't starve the other projects.
MemoryHigh=380M
MemoryMax=480M
EOF

cat > /etc/systemd/system/sales-agent-web.service <<EOF
[Unit]
Description=Sales agent web app (Next.js)
After=network-online.target docker.service
Wants=network-online.target

[Service]
$HARDEN
Environment=PORT=$PORT
Environment=HOSTNAME=127.0.0.1
WorkingDirectory=$BASE/current/web/apps/web
ExecStart=$NODE --max-old-space-size=320 server.js

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/sales-agent-worker.service <<EOF
[Unit]
Description=Sales agent worker (pg-boss jobs: agent turns, extraction, interview)
After=network-online.target docker.service
Wants=network-online.target

[Service]
$HARDEN
WorkingDirectory=$BASE/current/worker
ExecStart=$NODE --enable-source-maps --max-old-space-size=320 worker.mjs
# Lets in-flight jobs finish (the worker stops pg-boss gracefully within 20s).
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable sales-agent-web.service sales-agent-worker.service >/dev/null
echo "Units installed. Services start on the first deploy (needs $ENV_FILE and $BASE/current)."
