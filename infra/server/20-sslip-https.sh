#!/usr/bin/env bash
# Public HTTPS hostname for the sales agent on the shared VPS (aaPanel nginx),
# using sslip.io (the hostname resolves to the IP inside it) and a Let's Encrypt
# certificate from the certbot Docker image (webroot challenge, nginx keeps running).
# Idempotent: safe to re-run.
#
# Usage (on the VPS):  sudo bash 20-sslip-https.sh
# Optional env: SA_HOST, SA_UPSTREAM_PORT, SA_PUBLIC_PATHS=webhooks|all
#
# Upstream 127.0.0.1:3200 is either
#   - dev:  a reverse SSH tunnel from a laptop  (pnpm tunnel:webhook), or
#   - prod: the deployed Next.js app listening on 3200.
# SA_PUBLIC_PATHS=webhooks (default) only exposes /api/whatsapp/, /api/health and
# the /privacy and /data-deletion pages Meta needs to publish the app, so a
# tunnelled dev server's dashboard is never public. Use "all" for production.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run as root"; exit 1; }

HOST=${SA_HOST:-sales.57-129-139-194.sslip.io}
PORT=${SA_UPSTREAM_PORT:-3200}
PUBLIC_PATHS=${SA_PUBLIC_PATHS:-webhooks}
VHOST_DIR=/www/server/panel/vhost/nginx
VHOST=$VHOST_DIR/$HOST.conf
WEBROOT=/www/wwwroot/$HOST
LE=/etc/letsencrypt
NGINX=$(command -v nginx || echo /www/server/nginx/sbin/nginx)

reload_nginx() { "$NGINX" -t && "$NGINX" -s reload; }

mkdir -p "$WEBROOT/.well-known/acme-challenge"
chmod -R a+rX "$WEBROOT"

# --- 1. HTTP-only vhost so Let's Encrypt can reach the challenge -------------
if [[ ! -f $LE/live/$HOST/fullchain.pem ]]; then
  cat > "$VHOST" <<EOF
server {
    listen 80;
    server_name $HOST;
    location ^~ /.well-known/acme-challenge/ { root $WEBROOT; default_type text/plain; }
    location / { return 404; }
}
EOF
  reload_nginx
  docker run --rm \
    -v "$LE:/etc/letsencrypt" -v /var/lib/letsencrypt:/var/lib/letsencrypt -v "$WEBROOT:$WEBROOT" \
    certbot/certbot:v4.1.1 certonly --non-interactive --agree-tos --register-unsafely-without-email \
    --webroot -w "$WEBROOT" -d "$HOST" --key-type ecdsa
fi

# --- 2. HTTPS vhost ----------------------------------------------------------
if [[ $PUBLIC_PATHS == all ]]; then
  # Room for document uploads (MAX_UPLOAD_MB=20 plus multipart overhead); nginx's default is 1m.
  ROUTES="    location ^~ /api/whatsapp/ { client_max_body_size 1m; proxy_pass http://127.0.0.1:$PORT; }
    location / { client_max_body_size 25m; proxy_pass http://127.0.0.1:$PORT; }"
else
  ROUTES="    location ^~ /api/whatsapp/ { client_max_body_size 1m; proxy_pass http://127.0.0.1:$PORT; }
    location = /api/health { proxy_pass http://127.0.0.1:$PORT; }
    location = /privacy { proxy_pass http://127.0.0.1:$PORT; }
    location = /data-deletion { proxy_pass http://127.0.0.1:$PORT; }
    location / { return 404; }"
fi

cat > "$VHOST" <<EOF
# Managed by automated-sales-agent infra/server/20-sslip-https.sh — edits are overwritten.
server {
    listen 80;
    server_name $HOST;
    location ^~ /.well-known/acme-challenge/ { root $WEBROOT; default_type text/plain; }
    location / { return 308 https://\$host\$request_uri; }
}

server {
    listen 443 ssl http2;
    server_name $HOST;

    ssl_certificate     $LE/live/$HOST/fullchain.pem;
    ssl_certificate_key $LE/live/$HOST/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    add_header Strict-Transport-Security "max-age=31536000" always;
    add_header X-Content-Type-Options nosniff always;

    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
    proxy_connect_timeout 5s;
    proxy_read_timeout 60s;

$ROUTES

    access_log /www/wwwlogs/$HOST.log;
    error_log  /www/wwwlogs/$HOST.error.log;
}
EOF
reload_nginx

# --- 3. Renewal: twice daily, reload nginx only when a cert was renewed --------
cat > /etc/systemd/system/sales-agent-cert-renew.service <<EOF
[Unit]
Description=Renew sales agent sslip.io certificate
After=docker.service
[Service]
Type=oneshot
ExecStart=/usr/bin/docker run --rm -v $LE:/etc/letsencrypt -v /var/lib/letsencrypt:/var/lib/letsencrypt -v $WEBROOT:$WEBROOT certbot/certbot:v4.1.1 renew --cert-name $HOST --non-interactive
ExecStartPost=/bin/sh -c '$NGINX -t && $NGINX -s reload'
EOF
cat > /etc/systemd/system/sales-agent-cert-renew.timer <<EOF
[Unit]
Description=Renew sales agent sslip.io certificate twice daily
[Timer]
OnCalendar=*-*-* 03,15:17:00
RandomizedDelaySec=1h
Persistent=true
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now sales-agent-cert-renew.timer

echo "Published: https://$HOST  (upstream 127.0.0.1:$PORT, paths: $PUBLIC_PATHS)"
