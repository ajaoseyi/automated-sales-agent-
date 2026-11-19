# Sales Agent (demo)

AI sales agent for Nigerian SMEs. This repo holds the free demo flow: admin
setup, document extraction, the gap-filling interview, review/approve, the
WhatsApp-style sandbox chat, and the human handoff view.

## Layout

```
apps/web        Next.js (App Router): dashboard, auth, sandbox chat
apps/worker     pg-boss worker: agent turns, extraction, interview jobs
packages/db     SQL migrations, RLS, Kysely types, tenant helpers, seed
infra/server    VPS setup scripts (run by you, on the server)
```

## Database and tenancy

- Postgres 16 + pgvector on the VPS, bound to localhost. Locally you reach it
  through an SSH tunnel.
- Two login roles per environment:
  - `*_owner` owns the tables and runs migrations and seed only.
  - `*_app` is used by the web app and the worker. It is `NOBYPASSRLS`, owns
    nothing, and gets its rights from the group role `app_rw`.
- Every request or job runs in a transaction that sets `app.actor`,
  `app.user_id` and `app.business_id` with `set_config(..., true)` (the same as
  `SET LOCAL`), through `withTenant`, `withUser` or `withSystem` in `@sa/db`.
  The RLS policies check these settings against `memberships`.
- `system` (worker jobs and the channel router) is scoped to one business and
  cannot write prices, limits, bank details or team, or read bank details.
- Money is stored as integer **kobo** (`*_kobo` columns).
- Migrations are plain SQL in `packages/db/migrations`, run by
  `node-pg-migrate`. pg-boss and its queues are installed by the same command,
  as the owner role.

## Local setup (Milestone 1)

Prerequisites: Node 22+ and corepack (it ships with Node). `pnpm` here means
`corepack pnpm`.

1. **Server: install Postgres** (once, as root on the VPS):
   ```bash
   sudo mkdir -p /etc/sales-agent
   sudo install -m 600 /dev/null /etc/sales-agent/db.env
   sudo nano /etc/sales-agent/db.env
   #   PG_SUPERUSER_PASSWORD=... (Docker variant only)
   #   PROD_OWNER_PASSWORD=...  PROD_APP_PASSWORD=...
   #   DEV_OWNER_PASSWORD=...   DEV_APP_PASSWORD=...
   #   (openssl rand -hex 24 for each)
   sudo bash infra/server/10-postgres-docker.sh   # Postgres in a container on 127.0.0.1
   # or: sudo bash infra/server/10-postgres-apt.sh  (native PGDG install, Ubuntu LTS hosts)
   ```
2. **Laptop: open the tunnel** and leave it running:
   ```bash
   ssh -N -L 55432:localhost:5432 <user>@<vps-ip>
   ```
3. **Env:** `cp .env.example .env.local`. Fill in the four `*DATABASE*` URLs
   with the dev passwords, and set `BETTER_AUTH_SECRET` (`openssl rand -base64 32`).
   With `RESEND_API_KEY` left empty, magic links are printed to the web server's
   console. Set `SEED_OWNER_EMAIL` to your own email to sign in as the demo owner.
4. **Install, migrate, seed, test:**
   ```bash
   corepack pnpm install
   corepack pnpm db:migrate
   corepack pnpm db:seed          # prints the sandbox chat link
   corepack pnpm test             # RLS + job isolation (uses salesagent_test)
   ```
5. **Run:**
   ```bash
   corepack pnpm --filter @sa/web dev      # http://localhost:3000
   corepack pnpm --filter @sa/worker dev
   ```

## WhatsApp (Cloud API)

- Public webhook: `https://sales.57-129-139-194.sslip.io/api/whatsapp/webhook`
  (nginx on the VPS, Let's Encrypt cert, set up by `infra/server/20-sslip-https.sh`;
  renewal runs from the `sales-agent-cert-renew.timer` systemd timer).
- nginx forwards to `127.0.0.1:3200` on the VPS. In development that port is a
  reverse tunnel to your laptop: run `corepack pnpm tunnel:webhook` (reconnects
  by itself if the connection drops) next to
  `next dev`. Only `/api/whatsapp/*` and `/api/health` are public; everything
  else returns 404 (rerun the script with `SA_PUBLIC_PATHS=all` for production).
- Link a number to a business:
  `corepack pnpm db:link-whatsapp --business Carlot --phone-number-id <id> --mode test`
- Env: `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_ACCESS_TOKEN`
  (see `.env.example`). The worker sends the replies, so run it too.

## Stubbed security items (TODO)

- Phone / WhatsApp one-time-code login
- Virus scan of uploads (`documents.scan_status`)
- Re-entering a one-time code before sensitive changes
