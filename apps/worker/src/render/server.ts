// Page renderer for "Fill from website": loads a JavaScript-built page in
// headless Chrome and returns the HTML it ends up with.
//
// Runs as its own systemd service (sales-agent-render) under its own user and
// memory cap, so Chrome can't take the web app down or see its secrets.
// Chrome's traffic goes through a filtering proxy here that refuses private,
// loopback and link-local addresses, and connects to the IP it checked (so a
// site can't rebind DNS into our network between the check and the request).
//
// API (127.0.0.1 only):  POST /render {"url": "https://…"}  → {"html": "…"} | {"error": "…"}
//                        GET  /health                        → 200
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateIp } from "@sa/mcp";

const PORT = Number(process.env.RENDER_PORT ?? 3210);
const TIMEOUT_MS = Number(process.env.RENDER_TIMEOUT_MS ?? 25_000);
/** Chrome waits this long (virtual time) for the page's scripts to finish. */
const SETTLE_MS = 8_000;
const MAX_HTML_BYTES = 3_000_000;
const MAX_QUEUE = 4;
const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);
const CHROME =
  process.env.CHROME_PATH ??
  ["/opt/google/chrome/chrome", "/usr/bin/google-chrome", "/usr/bin/chromium-browser", "/usr/bin/chromium"].find((p) => existsSync(p));

class RenderError extends Error {}

// ------------------------------------------------------------ filtering proxy

/** The address to connect to, or null if the host is ours / private / unknown. */
async function allowedAddress(rawHost: string): Promise<string | null> {
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return null;
  if (net.isIP(host)) return privateIp(host) ? null : host;
  try {
    const addrs = await lookup(host, { all: true });
    if (!addrs.length || addrs.some((a) => privateIp(a.address))) return null;
    return addrs[0]!.address;
  } catch {
    return null;
  }
}

function splitHostPort(target: string): [string, number] {
  const m = target.match(/^(\[[^\]]+\]|[^:]+):(\d+)$/);
  return m ? [m[1]!, Number(m[2])] : [target, 443];
}

const proxy = http.createServer(async (req, res) => {
  // Plain-http requests arrive in absolute form: GET http://host/path
  let url: URL;
  try {
    url = new URL(req.url ?? "");
  } catch {
    return res.writeHead(400).end();
  }
  const port = Number(url.port || 80);
  const ip = url.protocol === "http:" && ALLOWED_PORTS.has(port) ? await allowedAddress(url.hostname) : null;
  if (!ip) return res.writeHead(403).end();
  const headers: http.OutgoingHttpHeaders = { ...req.headers, host: url.host };
  delete headers["proxy-connection"];
  delete headers["proxy-authorization"];
  const up = http.request({ host: ip, port, method: req.method, path: url.pathname + url.search, headers, setHost: false, timeout: TIMEOUT_MS }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on("error", () => res.destroy());
  up.on("timeout", () => up.destroy());
  req.pipe(up);
});

proxy.on("connect", async (req: http.IncomingMessage, sock: net.Socket, head: Buffer) => {
  sock.on("error", () => sock.destroy());
  const [host, port] = splitHostPort(req.url ?? "");
  const ip = ALLOWED_PORTS.has(port) ? await allowedAddress(host) : null;
  if (!ip) return sock.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  const up = net.connect(port, ip, () => {
    sock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) up.write(head);
    up.pipe(sock);
    sock.pipe(up);
  });
  up.setTimeout(TIMEOUT_MS, () => up.destroy());
  up.on("error", () => sock.destroy());
  sock.on("close", () => up.destroy());
});

// ------------------------------------------------------------ chrome

async function render(target: string, proxyPort: number): Promise<string> {
  if (!CHROME) throw new RenderError("Chrome isn't installed on this server.");
  const profile = await mkdtemp(join(tmpdir(), "sa-render-"));
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(
        CHROME,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-extensions",
          "--disable-sync",
          "--disable-background-networking",
          "--disable-component-update",
          "--disable-dev-shm-usage",
          "--disable-quic",
          "--mute-audio",
          "--blink-settings=imagesEnabled=false",
          "--renderer-process-limit=1",
          `--user-data-dir=${profile}`,
          `--proxy-server=http://127.0.0.1:${proxyPort}`,
          // Without this Chrome sends localhost straight out, past the proxy.
          "--proxy-bypass-list=<-loopback>",
          `--virtual-time-budget=${SETTLE_MS}`,
          "--dump-dom",
          target,
        ],
        // A bare environment: nothing of ours for a page to find.
        { env: { HOME: profile, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" }, stdio: ["ignore", "pipe", "ignore"], detached: true },
      );
      const chunks: Buffer[] = [];
      let size = 0;
      let failed: string | undefined;
      const kill = (why: string) => {
        failed ??= why;
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {
          // already gone
        }
      };
      const timer = setTimeout(() => kill("The page took too long to load."), TIMEOUT_MS);
      child.stdout.on("data", (b: Buffer) => {
        size += b.byteLength;
        if (size > MAX_HTML_BYTES) return kill("The page is too large.");
        chunks.push(b);
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(new RenderError(`Couldn't start Chrome: ${e.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (failed) return reject(new RenderError(failed));
        const html = Buffer.concat(chunks).toString("utf8");
        if (code !== 0 && !html) return reject(new RenderError(`Chrome exited with code ${code}.`));
        // Chrome's own "This site can't be reached" page, or nothing at all (newer
        // Chrome): what an unreachable or blocked address gets.
        if (!html.trim() || /id="main-frame-error"|class="neterror/.test(html)) return reject(new RenderError("Couldn't load that page."));
        resolve(html);
      });
    });
  } finally {
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

// ------------------------------------------------------------ api

/** One page at a time: the box can afford one Chrome, not several. */
let chain: Promise<unknown> = Promise.resolve();
let waiting = 0;

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      body += c;
      if (body.length > 4096) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(body));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

proxy.listen(0, "127.0.0.1", () => {
  const proxyPort = (proxy.address() as net.AddressInfo).port;
  const api = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") return send(res, CHROME ? 200 : 503, { ok: !!CHROME });
    if (req.method !== "POST" || req.url !== "/render") return send(res, 404, { error: "Not found." });
    let target: URL;
    try {
      const { url } = (await readJson(req)) as { url?: unknown };
      target = new URL(String(url));
      if (target.protocol !== "https:" && target.protocol !== "http:") throw new Error();
    } catch {
      return send(res, 400, { error: "Send {\"url\": \"https://…\"}." });
    }
    if (waiting >= MAX_QUEUE) return send(res, 503, { error: "Busy. Try again in a minute." });
    waiting++;
    const started = Date.now();
    const job = chain.then(() => render(target.href, proxyPort));
    chain = job.catch(() => {});
    try {
      const html = await job;
      console.log(`[render] ${target.host} ok ${html.length}B in ${Date.now() - started}ms`);
      send(res, 200, { html });
    } catch (e) {
      const msg = e instanceof RenderError ? e.message : "Couldn't load that page.";
      console.warn(`[render] ${target.host} failed in ${Date.now() - started}ms: ${e instanceof Error ? e.message : e}`);
      send(res, 502, { error: msg });
    } finally {
      waiting--;
    }
  });
  api.listen(PORT, "127.0.0.1", () => console.log(`[render] listening on 127.0.0.1:${PORT} (chrome: ${CHROME ?? "missing"}, proxy :${proxyPort})`));
});
