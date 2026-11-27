/**
 * server.ts
 * Minimal self-contained HTTP + SSE server (Node built-in http, no framework).
 * Routes:
 *   GET /api/state   -> one-shot JSON snapshot of all robots
 *   GET /api/config  -> thresholds + multicast info (so the UI matches the backend)
 *   GET /stream      -> Server-Sent Events: pushes a JSON snapshot at PUSH_HZ
 *   GET /            -> tiny built-in dev page (replaced by the React build later)
 */

import "./env"; // first: loads telemetry-ui/.env before other modules read process.env
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PUSH_HZ } from "./config";
import { getSettings } from "./settings";
import { Collector } from "./collector";
import { serializeConfig, serializeState } from "./serialize";
import { updateSettings, type Settings } from "./settings";
import { LOGS_DIR, listLogs, logPath, deleteLog, renameLog, trimLogToGameProgress, restoreLogBackup, exportLogForSslLogTools, exportedSslLogPath, importSslLogToolsLog, exportLogAsCsv, exportedCsvLogPath } from "./recorder";
import { OFFLINE_MODE, RUNTIME_MODE } from "./runtime";
import { listNetworkInterfaces, realInterfaces, resolveLocalIpSync } from "./receiver";
import { AUTH_REQUIRED, hasValidToken, needsToken } from "./auth";
import { execFile } from "node:child_process";

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/**
 * "199.199.1.124" stays as is; ".124" / "124" / "1.124" are completed with the
 * robot-network (telemetry interface) prefix, since operators know robots by
 * the last octet and the Raspberries keep moving between robots.
 */
function expandHostIp(raw: string): string | null {
  const t = raw.trim();
  if (IPV4.test(t)) return t;
  const tail = t.replace(/^\./, "");
  if (!/^\d{1,3}(\.\d{1,3}){0,2}$/.test(tail)) return null;
  const base =
    resolveLocalIpSync(getSettings().network.telemetry.interfaceIp) ??
    listNetworkInterfaces().find((i) => !i.virtual)?.address;
  if (!base) return null;
  const head = base.split(".");
  const parts = tail.split(".");
  const ip = [...head.slice(0, 4 - parts.length), ...parts].join(".");
  return IPV4.test(ip) ? ip : null;
}

/** One ICMP echo through the OS ping binary (no shell, fixed args). */
function pingOnce(ip: string): Promise<{ reachable: boolean; timeMs: number | null; output: string }> {
  const win = process.platform === "win32";
  const args = win ? ["-n", "1", "-w", "800", ip] : ["-c", "1", "-W", "1", ip];
  return new Promise((resolve) => {
    execFile("ping", args, { timeout: 3000, windowsHide: true }, (err, stdout) => {
      const out = String(stdout ?? "");
      // Windows returns exit 0 for "Destination host unreachable"; require a TTL reply
      const reachable = /ttl=/i.test(out) && !err;
      const m = out.match(/(?:time|tempo)[=<]\s*([\d.,]+)\s*ms/i);
      resolve({ reachable, timeMs: m ? Number(m[1].replace(",", ".")) : null, output: out.trim().split(/\r?\n/).slice(-4).join("\n") });
    });
  });
}
import { TestRunner } from "./testRunner";
import { KICK_STRENGTH_MAX_MS } from "./sender";
import { analyzeLog, deleteSidecar, metricsCsv } from "./testLog";

/** ?filter=1|0 overrides the vision filter setting for one analysis (A/B comparisons). */
const visionOpts = (v: string | null) => (v === "1" ? { filter: true } : v === "0" ? { filter: false } : {});
import { listTestRuns, readBaseline, saveBaseline, type Baseline } from "./baseline";

const here = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(here, "../web/dist"); // built React app (npm run build:web)

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".map": "application/json",
  ".woff2": "font/woff2",
};

// The UI is always same-origin (built app on this port, or Vite's proxy in
// dev), so no CORS by default: with "*" any page opened in a browser on the
// team network could POST robot commands. TELEMETRY_CORS_ANY=1 restores it for
// external tools that really need cross-origin access.
const CORS: Record<string, string> = process.env.TELEMETRY_CORS_ANY === "1"
  ? {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-File-Name, X-Telemetry-Token",
    }
  : {};

/** http://<ip>:<port> for every real IPv4 interface, so people know what to open. */
function shareUrls(port: number): string[] {
  return realInterfaces()
    .map((iface) => iface.address)
    .filter((ip) => ip && !ip.startsWith("127."))
    .map((ip) => `http://${ip}:${port}`);
}

function sendJson(res: http.ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { "Content-Type": "application/json", ...CORS });
  res.end(JSON.stringify(body));
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function readRawBody(req: http.IncomingMessage, maxBytes = 600_000_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("upload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/**
 * Serves the built React app from web/dist when present. Returns false if dist
 * doesn't exist yet (dev mode — Vite serves the UI instead). Unknown paths fall
 * back to index.html so client-side routing works.
 */
function tryServeStatic(url: string, res: http.ServerResponse): boolean {
  if (!fs.existsSync(DIST)) return false;

  const rel = url === "/" ? "/index.html" : url;
  let filePath = path.join(DIST, path.normalize(rel));

  if (!filePath.startsWith(DIST)) {
    res.writeHead(403, { ...CORS });
    res.end("forbidden");
    return true;
  }
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    filePath = path.join(DIST, "index.html"); // SPA fallback
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream", ...CORS });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

const DEV_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>telemetry-ui dev probe</title>
<style>
  body { font: 14px monospace; background:#111; color:#ddd; margin:16px; }
  h1 { font-size:16px; } .meta { color:#888; margin-bottom:12px; }
  .grid { display:grid; grid-template-columns:repeat(4,1fr); gap:8px; }
  .card { border:1px solid #333; border-radius:6px; padding:8px; }
  .card.off { opacity:.4; } .card.alert { border-color:#a33; }
  .bar { height:8px; background:#333; border-radius:4px; overflow:hidden; margin:4px 0; }
  .fill { height:100%; }
</style></head>
<body>
  <h1>telemetry-ui — dev probe (SSE)</h1>
  <div class="meta" id="meta">connecting…</div>
  <div class="grid" id="grid"></div>
<script>
  const grid = document.getElementById("grid");
  const meta = document.getElementById("meta");
  const es = new EventSource("/stream");
  es.onmessage = (e) => {
    const s = JSON.parse(e.data);
    meta.textContent = "packets=" + s.summary.packets + "  errors=" + s.summary.errors +
      "  robots=" + s.summary.robots + "  online=" + s.summary.online;
    grid.innerHTML = s.robots.map(r => {
      const batPct = Math.min(100, r.battery / 12.6 * 100);
      const col = r.battery < 8 ? "#e44" : r.battery < 9.5 ? "#ea3" : "#3c6";
      const cls = !r.online ? "card off" : (r.alerts.length ? "card alert" : "card");
      return '<div class="' + cls + '"><b>#' + r.id + '</b> ' +
        (r.online ? (r.alerts.length ? "\u26a0 " + r.alerts.length : "\u2713") : "offline") +
        '<div class="bar"><div class="fill" style="width:' + batPct + '%;background:' + col + '"></div></div>' +
        r.battery.toFixed(2) + "V · kick " + r.kickLoad.toFixed(0) + "%</div>";
    }).join("");
  };
  es.onerror = () => { meta.textContent = "disconnected — retrying…"; };
</script>
</body></html>`;

async function main(): Promise<void> {
  const collector = new Collector();
  await collector.start();
  const tests = new TestRunner(collector);

  const server = http.createServer(async (req, res) => {
    const url = (req.url ?? "/").split("?")[0];
    const query = new URLSearchParams((req.url ?? "").split("?")[1] ?? "");

    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      res.end();
      return;
    }

    if (url === "/api/auth") {
      sendJson(res, { required: AUTH_REQUIRED, ok: hasValidToken(req) });
      return;
    }

    if (needsToken(req.method, url) && !hasValidToken(req)) {
      sendJson(res, { error: "team password required" }, 401);
      return;
    }

    if (url === "/api/share") {
      sendJson(res, { urls: shareUrls(getSettings().network.httpPort), mode: RUNTIME_MODE });
      return;
    }

    if (url === "/api/state") {
      sendJson(res, serializeState(collector.view(), collector.summary(), collector.fieldView(), collector.gcView(), collector.record.status(), collector.replayStatus()));
      return;
    }

    if (url === "/api/config") {
      if (req.method === "POST") {
        try {
          updateSettings((await readJsonBody(req)) as Partial<Settings>);
          sendJson(res, serializeConfig());
        } catch {
          sendJson(res, { error: "invalid body" }, 400);
        }
        return;
      }
      sendJson(res, serializeConfig());
      return;
    }

    if (url === "/api/control") {
      if (req.method === "POST") {
        if (OFFLINE_MODE) {
          collector.commands.clearAll();
          sendJson(res, { error: "controls disabled in offline analysis mode", ...collector.commands.status() }, 423);
          return;
        }
        try {
          const body = (await readJsonBody(req)) as {
            id?: number;
            vx?: number;
            vy?: number;
            w?: number;
            active?: boolean;
            charge?: boolean;
            dribbler?: boolean;
            kickStrength?: number;
            dribblerSpeed?: number;
            front?: boolean;
            chip?: boolean;
            feedbackPeriodMs?: number;
          };
          const id = Number(body.id);
          if (!Number.isInteger(id) || id < 0 || id > 63) {
            sendJson(res, { error: "id required" }, 400);
            return;
          }
          // safety lock: while the game is on, refuse robot control entirely.
          // Don't even buffer the command so nothing can leak onto the wire.
          if (getSettings().gameOn) {
            collector.commands.clearAll();
            sendJson(res, { error: "controls locked while the game is on", ...collector.commands.status() }, 423);
            return;
          }
          if (collector.replayStatus()?.active) {
            collector.commands.clearAll();
            sendJson(res, { error: "controls locked while replay is active", ...collector.commands.status() }, 423);
            return;
          }
          if (body.active === false) {
            collector.commands.clear(id);
          } else {
            // NaN / Infinity / out-of-range values must never reach the wire:
            // protobuf would happily encode them and the robot would obey.
            const lim = getSettings().scales.bodySpeedMax;
            const n = (v: unknown, lo: number, hi: number): number | undefined => {
              if (v === undefined || v === null) return undefined;
              const x = Number(v);
              return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : 0;
            };
            const b = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
            collector.commands.set({
              id,
              vx: n(body.vx, -lim, lim),
              vy: n(body.vy, -lim, lim),
              w: n(body.w, -50, 50),
              charge: b(body.charge),
              dribbler: b(body.dribbler),
              kickStrength: n(body.kickStrength, 0, KICK_STRENGTH_MAX_MS),
              dribblerSpeed: n(body.dribblerSpeed, 0, 1),
              front: b(body.front),
              chip: b(body.chip),
              feedbackPeriodMs: n(body.feedbackPeriodMs, 0, 1000),
            });
          }
          sendJson(res, { ok: true, ...collector.commands.status() });
        } catch {
          sendJson(res, { error: "invalid body" }, 400);
        }
        return;
      }
      if (req.method === "DELETE") {
        collector.commands.clearAll();
        sendJson(res, { ok: true, ...collector.commands.status() });
        return;
      }
      sendJson(res, { error: "method not allowed" }, 405);
      return;
    }

    // ---- movement tests (backend runner) and metrics ----
    if (url === "/api/test/status") {
      sendJson(res, tests.status());
      return;
    }

    if (url === "/api/test/run" && req.method === "POST") {
      if (OFFLINE_MODE) {
        sendJson(res, { error: "controls disabled in offline analysis mode" }, 423);
        return;
      }
      try {
        sendJson(res, tests.start((await readJsonBody(req)) as Parameters<TestRunner["start"]>[0]));
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 409);
      }
      return;
    }

    if (url === "/api/test/runs") {
      sendJson(res, listTestRuns());
      return;
    }

    if (url.startsWith("/api/baseline/")) {
      const robotId = Number(url.slice("/api/baseline/".length));
      if (req.method === "POST") {
        try {
          sendJson(res, saveBaseline(robotId, (await readJsonBody(req)) as Partial<Baseline>));
        } catch (e) {
          sendJson(res, { error: (e as Error).message }, 400);
        }
        return;
      }
      sendJson(res, readBaseline(robotId));
      return;
    }

    if (url === "/api/test/stop" && req.method === "POST") {
      sendJson(res, tests.stop());
      return;
    }

    if (url.startsWith("/api/log/analysis/")) {
      try {
        const id = url.slice("/api/log/analysis/".length);
        const robot = query.get("robot");
        const team = query.get("team");
        sendJson(res, analyzeLog(
          id,
          robot !== null && robot !== "" ? Number(robot) : undefined,
          team === "blue" || team === "yellow" ? team : undefined,
          visionOpts(query.get("filter")),
        ));
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 400);
      }
      return;
    }

    if (url.startsWith("/api/log/metrics-csv/")) {
      try {
        const id = url.slice("/api/log/metrics-csv/".length);
        const robot = query.get("robot");
        const team = query.get("team");
        const csv = metricsCsv(
          id,
          robot !== null && robot !== "" ? Number(robot) : undefined,
          team === "blue" || team === "yellow" ? team : undefined,
          visionOpts(query.get("filter")),
        );
        res.writeHead(200, {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${id}_metrics.csv"`,
          ...CORS,
        });
        res.end(csv);
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 400);
      }
      return;
    }

    // ---- logging / recording ----
    if (url === "/api/log/status") {
      sendJson(res, collector.record.status());
      return;
    }

    if (url === "/api/log/start" && req.method === "POST") {
      if (OFFLINE_MODE) {
        sendJson(res, { error: "live recording disabled in offline analysis mode" }, 423);
        return;
      }
      try {
        const body = (await readJsonBody(req)) as { name?: string };
        const s = collector.record.start(body?.name);
        sendJson(res, s);
      } catch {
        sendJson(res, { error: "invalid body" }, 400);
      }
      return;
    }

    if (url === "/api/log/resume" && req.method === "POST") {
      if (OFFLINE_MODE) {
        sendJson(res, { error: "live recording disabled in offline analysis mode" }, 423);
        return;
      }
      try {
        const body = (await readJsonBody(req)) as { id?: string };
        if (!body?.id) { sendJson(res, { error: "id required" }, 400); return; }
        const s = collector.record.resume(body.id);
        sendJson(res, s);
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 400);
      }
      return;
    }

    if (url === "/api/log/stop" && req.method === "POST") {
      const s = collector.record.stop();
      sendJson(res, s);
      return;
    }

    if (url === "/api/log/list") {
      sendJson(res, listLogs());
      return;
    }

    if (url === "/api/log/import-ssl" && req.method === "POST") {
      try {
        const fileName = decodeURIComponent(String(req.headers["x-file-name"] ?? "imported-ssl-log.log.gz"));
        const body = await readRawBody(req);
        sendJson(res, importSslLogToolsLog(body, fileName));
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 400);
      }
      return;
    }

    if (url === "/api/log/open-folder" && req.method === "POST") {
      if (OFFLINE_MODE) {
        sendJson(res, { error: "open folder unavailable in offline container mode" }, 423);
        return;
      }
      const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
      try {
        fs.mkdirSync(LOGS_DIR, { recursive: true });
        const child = spawn(cmd, [LOGS_DIR], { detached: true, stdio: "ignore" });
        child.unref();
        sendJson(res, { ok: true, path: LOGS_DIR });
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 500);
      }
      return;
    }

    if (url.startsWith("/api/log/download/")) {
      const id = url.slice("/api/log/download/".length);
      const p = logPath(id);
      if (!p) { sendJson(res, { error: "not found" }, 404); return; }
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${id}.rlog"`,
        ...CORS,
      });
      fs.createReadStream(p).pipe(res);
      return;
    }

    if (url.startsWith("/api/log/download-ssl/")) {
      const id = url.slice("/api/log/download-ssl/".length);
      const p = exportedSslLogPath(id);
      if (!p) { sendJson(res, { error: "not found" }, 404); return; }
      res.writeHead(200, {
        "Content-Type": "application/gzip",
        "Content-Disposition": `attachment; filename="${id}.log.gz"`,
        ...CORS,
      });
      fs.createReadStream(p).pipe(res);
      return;
    }

    if (url.startsWith("/api/log/download-csv/")) {
      const id = url.slice("/api/log/download-csv/".length);
      const p = exportedCsvLogPath(id);
      if (!p) { sendJson(res, { error: "not found" }, 404); return; }
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${id}.csv"`,
        ...CORS,
      });
      fs.createReadStream(p).pipe(res);
      return;
    }

    if (url.startsWith("/api/log/rename/") && req.method === "POST") {
      try {
        const id = url.slice("/api/log/rename/".length);
        const active = collector.record.status();
        if (active.recording && active.id === id) {
          sendJson(res, { error: "cannot rename active recording" }, 409);
          return;
        }
        const body = (await readJsonBody(req)) as { name?: string };
        sendJson(res, renameLog(id, body?.name));
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 400);
      }
      return;
    }

    if (url.startsWith("/api/log/trim-progress/") && req.method === "POST") {
      try {
        const id = url.slice("/api/log/trim-progress/".length);
        const active = collector.record.status();
        if (active.recording && active.id === id) {
          sendJson(res, { error: "cannot trim active recording" }, 409);
          return;
        }
        sendJson(res, trimLogToGameProgress(id));
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 400);
      }
      return;
    }

    if (url.startsWith("/api/log/restore-backup/") && req.method === "POST") {
      try {
        const id = url.slice("/api/log/restore-backup/".length);
        const active = collector.record.status();
        if (active.recording && active.id === id) {
          sendJson(res, { error: "cannot restore active recording" }, 409);
          return;
        }
        sendJson(res, restoreLogBackup(id));
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 400);
      }
      return;
    }

    if (url.startsWith("/api/log/export-ssl/") && req.method === "POST") {
      try {
        const id = url.slice("/api/log/export-ssl/".length);
        const active = collector.record.status();
        if (active.recording && active.id === id) {
          sendJson(res, { error: "cannot export active recording" }, 409);
          return;
        }
        sendJson(res, await exportLogForSslLogTools(id));
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 400);
      }
      return;
    }

    if (url.startsWith("/api/log/export-csv/") && req.method === "POST") {
      try {
        const id = url.slice("/api/log/export-csv/".length);
        const active = collector.record.status();
        if (active.recording && active.id === id) {
          sendJson(res, { error: "cannot export active recording" }, 409);
          return;
        }
        sendJson(res, await exportLogAsCsv(id));
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 400);
      }
      return;
    }

    if (url.startsWith("/api/log/") && req.method === "DELETE") {
      const id = url.slice("/api/log/".length);
      const active = collector.record.status();
      if (active.recording && active.id === id) {
        sendJson(res, { error: "cannot delete active recording" }, 409);
        return;
      }
      const ok = deleteLog(id);
      if (!ok) { sendJson(res, { error: "not found" }, 404); return; }
      deleteSidecar(id);
      sendJson(res, { ok: true });
      return;
    }

    // ---- replay ----
    if (url === "/api/replay/status") {
      sendJson(res, collector.replayStatus());
      return;
    }
    if (url === "/api/replay/load" && req.method === "POST") {
      try {
        const body = (await readJsonBody(req)) as { id?: string; name?: string; autoplay?: boolean };
        if (!body?.id) { sendJson(res, { error: "id required" }, 400); return; }
        await collector.loadReplay(body.id, body.name || body.id);
        if (body.autoplay !== false) collector.replayPlay();
        sendJson(res, collector.replayStatus());
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 400);
      }
      return;
    }
    if (url === "/api/replay/unload" && req.method === "POST") {
      collector.unloadReplay();
      sendJson(res, { ok: true });
      return;
    }
    if (url === "/api/replay/play" && req.method === "POST") {
      collector.replayPlay();
      sendJson(res, collector.replayStatus());
      return;
    }
    if (url === "/api/replay/pause" && req.method === "POST") {
      collector.replayPause();
      sendJson(res, collector.replayStatus());
      return;
    }
    if (url === "/api/replay/seek" && req.method === "POST") {
      try {
        const body = (await readJsonBody(req)) as { ms?: number };
        collector.replaySeek(Number(body?.ms ?? 0));
        sendJson(res, collector.replayStatus());
      } catch {
        sendJson(res, { error: "invalid body" }, 400);
      }
      return;
    }
    if (url === "/api/replay/speed" && req.method === "POST") {
      try {
        const body = (await readJsonBody(req)) as { speed?: number };
        collector.replaySetSpeed(Number(body?.speed ?? 1));
        sendJson(res, collector.replayStatus());
      } catch {
        sendJson(res, { error: "invalid body" }, 400);
      }
      return;
    }

    if (url === "/api/network/status") {
      sendJson(res, {
        ts: Date.now(),
        streams: collector.networkStatus(),
        interfaces: listNetworkInterfaces(),
        sources: collector.feedbackSources(),
        robotTable: collector.robotTable.view(),
        raspberries: collector.raspberries(),
        sweeping: collector.pis.isSweeping,
        sweptAt: collector.pis.sweptAt,
      });
      return;
    }

    if (url === "/api/network/rescan" && req.method === "POST") {
      try {
        const body = (await readJsonBody(req).catch(() => ({}))) as { forgetOffline?: boolean };
        const result = await collector.rescan({ forgetOffline: body?.forgetOffline === true });
        sendJson(res, { ok: true, ...result, streams: collector.networkStatus() });
      } catch (e) {
        sendJson(res, { error: (e as Error).message }, 500);
      }
      return;
    }

    if (url === "/api/network/ping" && req.method === "POST") {
      try {
        const body = (await readJsonBody(req)) as { ip?: string };
        const ip = expandHostIp(String(body?.ip ?? ""));
        if (!ip) {
          sendJson(res, { error: "use a full IPv4 (199.199.1.124) or just the last part (.124)" }, 400);
          return;
        }
        // like `namingResolution --rasp`: also say whether this IP is sending feedback
        const feedback = collector.feedbackSources().find((src) => src.address === ip) ?? null;
        const cached = collector.robotTable.view().entries.find((e) => e.ip === ip) ?? null;
        const [ping, probe] = await Promise.all([pingOnce(ip), collector.pis.check(ip)]);
        // ICMP may be filtered; an answer on the ssh port also proves the host is up
        sendJson(res, { ip, ...ping, reachable: ping.reachable || probe.up, ssh: probe.ssh, feedback, cached });
      } catch {
        sendJson(res, { error: "invalid body" }, 400);
      }
      return;
    }

    if (url === "/stream") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        ...CORS,
      });

      // Each client gets every feedback packet since its previous frame
      // (registry sample ring), so charts see 100 Hz feedback instead of one
      // value per push. `?samples=0` opts out for lightweight viewers.
      const wantSamples = query.get("samples") !== "0";
      let lastSeq = 0;
      const tick = () => {
        let samples;
        if (wantSamples) {
          samples = collector.samplesSince(lastSeq);
          lastSeq = collector.latestSampleSeq;
        }
        const payload = serializeState(collector.view(), collector.summary(), collector.fieldView(), collector.gcView(), collector.record.status(), collector.replayStatus(), samples);
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };
      tick(); // send immediately so the client doesn't wait a full interval
      const interval = setInterval(tick, 1000 / PUSH_HZ);
      req.on("close", () => clearInterval(interval));
      return;
    }

    // built React app (production single-process mode)
    if (tryServeStatic(url, res)) return;

    // dev fallback: tiny built-in probe page when web/dist isn't built yet
    if (url === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...CORS });
      res.end(DEV_PAGE);
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain", ...CORS });
    res.end("not found");
  });

  const httpPort = getSettings().network.httpPort;
  server.listen(httpPort, () => {
    const mode = fs.existsSync(DIST) ? "serving built UI" : "dev (use Vite :5173)";
    console.log(`HTTP + SSE on http://localhost:${httpPort}  (${RUNTIME_MODE}, iface ${collector.interface}) — ${mode}`);
    for (const u of shareUrls(httpPort)) console.log(`  on the network: ${u}`);
    if (!AUTH_REQUIRED && RUNTIME_MODE === "live") {
      console.warn("  ! TELEMETRY_TOKEN not set: anyone who opens the page can command robots");
    }
    console.log(`  GET /api/state   GET /api/config   GET /stream   GET / (UI)`);
    console.log("Ctrl+C to stop");
  });

  process.on("SIGINT", () => {
    collector.stop();
    server.close();
    console.log("\nStopped.");
    process.exit(0);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
