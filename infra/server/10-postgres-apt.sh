#!/usr/bin/env bash
# Install Postgres 16 + pgvector from the PGDG apt repo, bind to localhost only,
# and create databases + roles. Idempotent: safe to re-run.
#
# Usage (as root on the VPS):
#   sudo install -m 600 /dev/null /etc/sales-agent/db.env   # then edit it, see below
#   sudo bash infra/server/10-postgres-apt.sh
#
# /etc/sales-agent/db.env must define (strong random passwords, `openssl rand -hex 24` — hex so they need no URL-encoding):
#   PROD_OWNER_PASSWORD=...   PROD_APP_PASSWORD=...
#   DEV_OWNER_PASSWORD=...    DEV_APP_PASSWORD=...
# Set CREATE_DEV_DBS=0 in that file to skip the dev/test databases.
set -euo pipefail

ENV_FILE=/etc/sales-agent/db.env
[[ $EUID -eq 0 ]] || { echo "run as root"; exit 1; }
[[ -f $ENV_FILE ]] || { echo "missing $ENV_FILE"; exit 1; }
# shellcheck disable=SC1090
source "$ENV_FILE"
: "${PROD_OWNER_PASSWORD:?}" "${PROD_APP_PASSWORD:?}"
CREATE_DEV_DBS=${CREATE_DEV_DBS:-1}
if [[ $CREATE_DEV_DBS == 1 ]]; then : "${DEV_OWNER_PASSWORD:?}" "${DEV_APP_PASSWORD:?}"; fi

PG_VER=16

# --- packages ---------------------------------------------------------------
if ! dpkg -s "postgresql-$PG_VER" >/dev/null 2>&1; then
  apt-get update
  apt-get install -y --no-install-recommends postgresql-common ca-certificates
  /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
  apt-get install -y --no-install-recommends "postgresql-$PG_VER" "postgresql-$PG_VER-pgvector"
fi
dpkg -s "postgresql-$PG_VER-pgvector" >/dev/null 2>&1 || apt-get install -y --no-install-recommends "postgresql-$PG_VER-pgvector"

CONF_DIR=/etc/postgresql/$PG_VER/main
CONF_D=$CONF_DIR/conf.d
mkdir -p "$CONF_D"

# --- config: localhost only, small-VPS tuning, bounded logs -------------------
cat > "$CONF_D/10-sales-agent.conf" <<'EOF'
listen_addresses = 'localhost'
password_encryption = scram-sha-256
max_connections = 40
shared_buffers = 128MB
work_mem = 4MB
maintenance_work_mem = 64MB
log_min_duration_statement = 1000
log_rotation_size = 20MB
log_truncate_on_rotation = on
EOF

# Remove any non-local host lines and make sure local TCP uses scram.
HBA=$CONF_DIR/pg_hba.conf
if ! grep -q '# sales-agent managed' "$HBA"; then
  cp "$HBA" "$HBA.bak.$(date +%s)"
  cat > "$HBA" <<'EOF'
# sales-agent managed
local   all   postgres                 peer
local   all   all                      scram-sha-256
host    all   all   127.0.0.1/32       scram-sha-256
host    all   all   ::1/128            scram-sha-256
EOF
fi

systemctl enable --now postgresql
systemctl restart postgresql

psql_su() { sudo -u postgres psql -v ON_ERROR_STOP=1 -qAt "$@"; }

ensure_role() { # name password attrs
  local name=$1 pw=$2 attrs=$3
  if [[ -z $(psql_su -c "select 1 from pg_roles where rolname='$name'") ]]; then
    psql_su -c "create role $name login $attrs password '$pw'"
  else
    psql_su -c "alter role $name $attrs password '$pw'"
  fi
}

ensure_db() { # db owner app
  local db=$1 owner=$2 app=$3
  [[ -n $(psql_su -c "select 1 from pg_database where datname='$db'") ]] || psql_su -c "create database $db owner $owner"
  psql_su -d "$db" <<SQL
create extension if not exists vector;
create extension if not exists pgcrypto;
revoke all on database $db from public;
grant connect, temporary on database $db to $owner, $app;
revoke create on schema public from public;
alter schema public owner to $owner;
grant usage on schema public to $app;
SQL
}

# Owner: owns tables, runs migrations. App: limited, can never bypass RLS.
# Migrations grant table privileges to the NOLOGIN group role app_rw only, so the
# same SQL works for prod (sa_app) and dev (sa_dev_app). Each login role can only
# CONNECT to its own databases.
[[ -n $(psql_su -c "select 1 from pg_roles where rolname='app_rw'") ]] ||   psql_su -c "create role app_rw nologin nosuperuser nocreatedb nocreaterole nobypassrls"

ensure_role sa_owner "$PROD_OWNER_PASSWORD" "nosuperuser nocreatedb nocreaterole nobypassrls"
ensure_role sa_app   "$PROD_APP_PASSWORD"   "nosuperuser nocreatedb nocreaterole nobypassrls inherit"
psql_su -c "grant app_rw to sa_app"
ensure_db salesagent sa_owner sa_app

if [[ $CREATE_DEV_DBS == 1 ]]; then
  ensure_role sa_dev_owner "$DEV_OWNER_PASSWORD" "nosuperuser nocreatedb nocreaterole nobypassrls"
  ensure_role sa_dev_app   "$DEV_APP_PASSWORD"   "nosuperuser nocreatedb nocreaterole nobypassrls inherit"
  psql_su -c "grant app_rw to sa_dev_app"
  ensure_db salesagent_dev  sa_dev_owner sa_dev_app
  ensure_db salesagent_test sa_dev_owner sa_dev_app
fi

echo "Postgres $PG_VER ready. Listening on:"
ss -ltnp | grep 5432 || true
psql_su -c "select extversion from pg_extension where extname='vector'" -d salesagent | sed 's/^/pgvector /'
