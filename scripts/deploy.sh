#!/usr/bin/env bash
# Build the web app + worker locally and ship them to the VPS as a new release.
# The server is too small (2 GB, shared) to build Next.js itself, so it only
# unpacks, switches /opt/sales-agent/current and restarts the services.
# A failed health check rolls back to the previous release.
#
# Usage:  corepack pnpm deploy:server              (build + ship)
#         SKIP_BUILD=1 corepack pnpm deploy:server (ship the existing build)
# Env:    DEPLOY_HOST (default ubuntu@57.129.139.194; needs passwordless sudo)
#
# One-time server setup: infra/server/30-app-services.sh and /etc/sales-agent/app.env.
# Note: this ships the working tree as it is, uncommitted changes included.
set -euo pipefail

HOST=${DEPLOY_HOST:-ubuntu@57.129.139.194}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

SHA=$(git rev-parse --short HEAD 2>/dev/null || echo nogit)
git diff --quiet HEAD 2>/dev/null || SHA="$SHA-dirty"
ID="$(date -u +%Y%m%d-%H%M%S)-$SHA"
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT

if [[ -z ${SKIP_BUILD:-} ]]; then
  echo "== build ($ID)"
  corepack pnpm --filter @sa/worker build
  corepack pnpm --filter @sa/web build
fi

SA=apps/web/.next/standalone
[[ -f $SA/apps/web/server.js && -f apps/worker/dist/worker.mjs && -f apps/worker/dist/render.mjs ]] || { echo "build output missing"; exit 1; }

echo "== package"
# Standalone omits static assets; they go next to the app's .next folder.
rm -rf "$SA/apps/web/.next/static"
cp -r apps/web/.next/static "$SA/apps/web/.next/static"
[[ -d apps/web/public ]] && { rm -rf "$SA/apps/web/public"; cp -r apps/web/public "$SA/apps/web/public"; }
# Symlinks are kept as-is (absolute Windows paths); the server rewrites them.
tar -czf "$STAGE/web.tgz" -C "$SA" .
tar -czf "$STAGE/worker.tgz" -C apps/worker/dist worker.mjs worker.mjs.map render.mjs render.mjs.map
du -h "$STAGE"/*.tgz | sed 's/^/   /'

echo "== upload to $HOST"
ssh -o BatchMode=yes "$HOST" "mkdir -p /tmp/sa-deploy-$ID"
scp -q -o BatchMode=yes "$STAGE/web.tgz" "$STAGE/worker.tgz" "$HOST:/tmp/sa-deploy-$ID/"

echo "== activate"
ssh -o BatchMode=yes "$HOST" "sudo -n bash -s -- '$ID'" <<'REMOTE'
set -euo pipefail
ID=$1
BASE=/opt/sales-agent
REL=$BASE/releases/$ID
UP=/tmp/sa-deploy-$ID
[[ -f /etc/sales-agent/app.env ]] || { echo "missing /etc/sales-agent/app.env"; exit 1; }
systemctl cat sales-agent-web >/dev/null 2>&1 || { echo "run infra/server/30-app-services.sh first"; exit 1; }

mkdir -p "$REL/web" "$REL/worker"
tar -xzf "$UP/web.tgz" -C "$REL/web" --no-same-owner
tar -xzf "$UP/worker.tgz" -C "$REL/worker" --no-same-owner
rm -rf "$UP"

# pnpm symlinks were absolute paths on the build machine: point them inside the release.
find "$REL/web" -type l -print0 | while IFS= read -r -d '' l; do
  t=$(readlink "$l")
  case $t in */.next/standalone/*) ln -sfn --relative "$REL/web/${t#*/.next/standalone/}" "$l" ;; esac
done
broken=$(find "$REL/web" -xtype l | wc -l)
[[ $broken -eq 0 ]] || { echo "$broken broken symlinks:"; find "$REL/web" -xtype l | head; exit 1; }
find "$REL/web/node_modules/.pnpm" -maxdepth 1 -name '@img+sharp-win32*' -exec rm -rf {} + 2>/dev/null || true
chown -R root:root "$REL"; chmod -R a+rX "$REL"

PREV=$(readlink -f "$BASE/current" 2>/dev/null || true)
ln -sfn "$REL" "$BASE/current.new" && mv -Tf "$BASE/current.new" "$BASE/current"
systemctl restart sales-agent-worker sales-agent-web
# Optional page renderer (infra/server/40-render-service.sh); not part of the health check.
if systemctl cat sales-agent-render >/dev/null 2>&1; then systemctl restart sales-agent-render || echo "warning: sales-agent-render didn't restart"; fi

healthy() {
  for _ in $(seq 1 30); do
    if curl -fsS -m 3 http://127.0.0.1:3200/api/health >/dev/null 2>&1 && systemctl is-active -q sales-agent-worker; then return 0; fi
    sleep 1
  done
  return 1
}
if healthy; then
  echo "release $ID is live"
  ls -1dt "$BASE"/releases/*/ | tail -n +4 | xargs -r rm -rf   # keep the last 3
else
  echo "health check failed; last logs:"
  journalctl -u sales-agent-web -u sales-agent-worker -n 30 --no-pager || true
  if [[ -n $PREV && -d $PREV && $PREV != "$REL" ]]; then
    ln -sfn "$PREV" "$BASE/current.new" && mv -Tf "$BASE/current.new" "$BASE/current"
    systemctl restart sales-agent-worker sales-agent-web
    systemctl cat sales-agent-render >/dev/null 2>&1 && systemctl restart sales-agent-render || true
    echo "rolled back to $(basename "$PREV")"
  fi
  exit 1
fi
REMOTE
