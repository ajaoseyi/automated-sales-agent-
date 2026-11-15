#!/usr/bin/env bash
# Postgres 16 + pgvector in a Docker container, published on 127.0.0.1 only,
# then create databases + roles. Idempotent: safe to re-run.
# Use this on hosts where the PGDG apt repo doesn't support the Ubuntu release
# (or other projects share the box). The apt variant is 10-postgres-apt.sh.
#
# Usage (as root on the VPS):
#   sudo install -m 600 /dev/null /etc/sales-agent/db.env   # then edit it, see below
#   sudo bash 10-postgres-docker.sh
#
# /etc/sales-agent/db.env must define (`openssl rand -hex 24` — hex so no URL-encoding):
#   PG_SUPERUSER_PASSWORD=...  (container superuser; only used on first start)
#   PROD_OWNER_PASSWORD=...    PROD_APP_PASSWORD=...
#   DEV_OWNER_PASSWORD=...     DEV_APP_PASSWORD=...
# Optional: CREATE_DEV_DBS=0, PG_IMAGE=..., PG_MEMORY=512m
#
# Remove everything:  docker rm -f sa-postgres && docker volume rm sa-pgdata
set -euo pipefail

ENV_FILE=/etc/sales-agent/db.env
[[ $EUID -eq 0 ]] || { echo "run as root"; exit 1; }
[[ -f $ENV_FILE ]] || { echo "missing $ENV_FILE"; exit 1; }
# shellcheck disable=SC1090
source "$ENV_FILE"
: "${PG_SUPERUSER_PASSWORD:?}" "${PROD_OWNER_PASSWORD:?}" "${PROD_APP_PASSWORD:?}"
CREATE_DEV_DBS=${CREATE_DEV_DBS:-1}
if [[ $CREATE_DEV_DBS == 1 ]]; then : "${DEV_OWNER_PASSWORD:?}" "${DEV_APP_PASSWORD:?}"; fi

PG_IMAGE=${PG_IMAGE:-pgvector/pgvector:0.8.0-pg16}
PG_MEMORY=${PG_MEMORY:-512m}
CT=sa-postgres
VOL=sa-pgdata

command -v docker >/dev/null || { echo "docker not installed"; exit 1; }

# --- container ----------------------------------------------------------------
if ! docker container inspect "$CT" >/dev/null 2>&1; then
  if ss -ltn | grep -qE '[:.]5432\s'; then echo "port 5432 already in use on the host"; exit 1; fi
  docker volume create "$VOL" >/dev/null
  # Password goes in via the environment (not argv), so it never shows in `ps`.
  POSTGRES_PASSWORD=$PG_SUPERUSER_PASSWORD docker run -d \
    --name "$CT" \
    --restart unless-stopped \
    --memory "$PG_MEMORY" \
    --shm-size 128m \
    --log-driver json-file --log-opt max-size=10m --log-opt max-file=3 \
    -e POSTGRES_PASSWORD \
    -e POSTGRES_INITDB_ARGS="--auth-host=scram-sha-256" \
    -v "$VOL":/var/lib/postgresql/data \
    -p 127.0.0.1:5432:5432 \
    "$PG_IMAGE" \
    postgres \
      -c password_encryption=scram-sha-256 \
      -c max_connections=40 \
      -c shared_buffers=128MB \
      -c work_mem=4MB \
      -c maintenance_work_mem=64MB \
      -c log_min_duration_statement=1000 >/dev/null
  echo "started $CT ($PG_IMAGE)"
else
  docker start "$CT" >/dev/null
fi

# Never publish on a public interface (Docker bypasses ufw).
if docker port "$CT" 5432 | grep -vq '^127\.0\.0\.1:'; then
  echo "ERROR: $CT is published on a non-loopback address:"; docker port "$CT" 5432; exit 1
fi

for _ in $(seq 1 60); do
  docker exec "$CT" pg_isready -U postgres -q && break
  sleep 1
done
docker exec "$CT" pg_isready -U postgres -q || { echo "postgres did not become ready"; docker logs --tail 50 "$CT"; exit 1; }

# Inside the container the local socket is trusted; only host root can `docker exec`.
psql_su() { docker exec -i "$CT" psql -U postgres -v ON_ERROR_STOP=1 -qAt "$@"; }

ensure_role() { # name password attrs  (SQL via stdin so passwords stay out of argv)
  local name=$1 pw=$2 attrs=$3
  if [[ -z $(psql_su -c "select 1 from pg_roles where rolname='$name'") ]]; then
    psql_su <<<"create role $name login $attrs password '$pw';"
  else
    psql_su <<<"alter role $name $attrs password '$pw';"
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
# Migrations grant table privileges to the NOLOGIN group role app_rw only.
[[ -n $(psql_su -c "select 1 from pg_roles where rolname='app_rw'") ]] || psql_su -c "create role app_rw nologin nosuperuser nocreatedb nocreaterole nobypassrls"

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

echo "Postgres ready in container $CT. Published on:"
docker port "$CT" 5432
psql_su -d salesagent -c "select 'postgres ' || current_setting('server_version') union all select 'pgvector ' || extversion from pg_extension where extname='vector'"
