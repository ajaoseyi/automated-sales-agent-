#!/usr/bin/env node
// Dev only: keep a reverse SSH tunnel from the VPS (127.0.0.1:3200, behind
// https://sales.57-129-139-194.sslip.io) to the local Next.js dev server, and
// reconnect whenever it drops. Ctrl+C to stop.
//
// Env overrides: TUNNEL_HOST (user@host), TUNNEL_REMOTE_PORT, TUNNEL_LOCAL_PORT.
import { spawn } from "node:child_process";

const host = process.env.TUNNEL_HOST || "ubuntu@57.129.139.194";
const remotePort = process.env.TUNNEL_REMOTE_PORT || "3200";
const localPort = process.env.TUNNEL_LOCAL_PORT || "3000";

const args = [
  "-N",
  "-o", "ExitOnForwardFailure=yes", // exit (and retry) if the remote port is still held by a dead session
  "-o", "ServerAliveInterval=15", // notice a dead link within ~45s instead of hanging
  "-o", "ServerAliveCountMax=3",
  "-o", "ConnectTimeout=15",
  "-o", "BatchMode=yes", // never stop to ask for a password
  "-R", `127.0.0.1:${remotePort}:localhost:${localPort}`,
  host,
];

let child = null;
let stopping = false;
let delay = 2_000;
const MAX_DELAY = 30_000;

const log = (msg) => console.log(`[tunnel ${new Date().toLocaleTimeString()}] ${msg}`);

/**
 * When the laptop sleeps or changes network, the server keeps the old session
 * (and the port) open for a long time, so every reconnect fails with "remote
 * port forwarding failed". Close our own stale sshd session holding the port.
 * Only touches a listener on 127.0.0.1:<remotePort> owned by the same user.
 */
function freeRemotePort() {
  return new Promise((resolve) => {
    // ss only shows the owning process with root rights (passwordless sudo on the VPS).
    // Only an sshd session of this login user is closed, never another service.
    const script = `pid=$(sudo -n ss -ltnpH 'sport = :${remotePort}' 2>/dev/null | grep '"sshd"' | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2); ` +
      `if [ -n "$pid" ] && [ "$(ps -o user= -p "$pid")" = "$(whoami)" ]; then kill "$pid" && echo "closed stale session $pid"; ` +
      `else echo "nothing to close on port ${remotePort}"; fi`;
    const p = spawn("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, script], { stdio: ["ignore", "pipe", "inherit"] });
    p.stdout.on("data", (d) => log(String(d).trim()));
    p.on("exit", () => resolve());
    p.on("error", () => resolve());
  });
}

function connect() {
  const startedAt = Date.now();
  let portBusy = false;
  log(`connecting ${host}: remote 127.0.0.1:${remotePort} -> localhost:${localPort}`);
  child = spawn("ssh", args, { stdio: ["ignore", "inherit", "pipe"] });
  child.stderr.on("data", (d) => {
    const text = String(d);
    if (text.includes("remote port forwarding failed")) portBusy = true;
    process.stderr.write(text);
  });
  child.on("error", (e) => log(`could not start ssh: ${e.message}`));
  child.on("exit", async (code, signal) => {
    child = null;
    if (stopping) return;
    if (portBusy) {
      log(`remote port ${remotePort} is held by a stale session; closing it`);
      await freeRemotePort();
      delay = 2_000;
    } else {
      // A connection that lived a while was healthy: retry quickly. Repeated quick
      // failures (network down) back off up to 30s.
      delay = Date.now() - startedAt > 60_000 ? 2_000 : Math.min(delay * 2, MAX_DELAY);
    }
    log(`ssh exited (${signal ?? `code ${code}`}); reconnecting in ${delay / 1000}s`);
    setTimeout(connect, delay);
  });
}

function stop() {
  stopping = true;
  log("stopping");
  child?.kill();
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

connect();
