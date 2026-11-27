/**
 * vision-eval.ts — does the Kalman vision filter reduce vision errors?
 *
 * Replays the SSL-Vision packets of one or more .rlog recordings through the field
 * pipeline twice (filter OFF = current behaviour, filter ON = visionFilter.ts) and
 * compares both against references that do not depend on either method:
 *
 *   stationary  1 s windows in which the robot did not move (judged on the raw
 *               detections' medians). Truth = window median, true velocity = 0.
 *               → position / orientation RMS error, velocity RMS (should be 0)
 *   jumps       consecutive outputs implying > 5 m/s: physically impossible
 *   wheels      our robots' speed from vision vs the speed their encoders report
 *               (Feedback vx, vy), best lag for each method → RMSE
 *   test runs   logs with a test sidecar (logs/tests/<id>.json): the test report's
 *               vision metrics (odometry × vision, σ_evn, lag) OFF vs ON
 *
 * Usage (from telemetry-ui/):
 *   npx tsx scripts/vision-eval.ts <logs dir | file.rlog>... [--team blue|yellow] [--json out.json]
 *
 * A directory is scanned recursively for .rlog files. For the test-run section the
 * logs root (the folder holding recordings/ and tests/) is found from the path.
 */

import fs from "node:fs";
import path from "node:path";

// ---------------------------------------------------------------- args

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const teamArg = opt("--team");
const jsonOut = opt("--json");
if (!args.length) {
  console.error("usage: npx tsx scripts/vision-eval.ts <logs dir | file.rlog>... [--team blue|yellow] [--json out.json]");
  process.exit(1);
}

function findLogs(p: string): string[] {
  const st = fs.statSync(p);
  if (st.isFile()) return p.endsWith(".rlog") ? [path.resolve(p)] : [];
  return fs.readdirSync(p).flatMap((f) => findLogs(path.join(p, f)));
}
const files = [...new Set(args.flatMap(findLogs))].sort();
if (!files.length) {
  console.error("no .rlog files found");
  process.exit(1);
}

/** logs root for a file: the folder above recordings/ trimmed/ backups/, else its own folder. */
function logsRoot(file: string): string {
  const dir = path.dirname(file);
  return ["recordings", "trimmed", "backups"].includes(path.basename(dir)) ? path.dirname(dir) : dir;
}

// testLog/recorder read TELEMETRY_LOGS_DIR at import time: set it before importing
process.env.TELEMETRY_LOGS_DIR ??= logsRoot(files[0]);

const { FieldRegistry } = await import("../src/field");
const { loadVisionWrapperType } = await import("../src/visionProto");
const { loadFeedbackType } = await import("../src/proto");
const { getSettings } = await import("../src/settings");
const { analyzeLog, readSidecar } = await import("../src/testLog");

const team: "blue" | "yellow" = teamArg === "yellow" || teamArg === "blue" ? teamArg : getSettings().team;
const Vision = loadVisionWrapperType();
const Feedback = loadFeedbackType();

// ---------------------------------------------------------------- reading

interface Rec { t: number; type: number; payload: Buffer }
function* records(file: string): Generator<Rec> {
  const buf = fs.readFileSync(file);
  if (buf.length < 16 || buf.subarray(0, 12).toString("utf8") !== "SSL_LOG_FILE") throw new Error("not an SSL log file");
  let off = 16;
  while (off + 16 <= buf.length) {
    const ts = buf.readBigInt64BE(off);
    const type = buf.readInt32BE(off + 8);
    const size = buf.readInt32BE(off + 12);
    const po = off + 16;
    if (size < 0 || po + size > buf.length) break;
    yield { t: Number(ts / 1000n) / 1e6, type, payload: buf.subarray(po, po + size) };
    off = po + size;
  }
}

interface Sample { t: number; x: number; y: number; w: number; vx?: number; vy?: number; cam?: number }
type Series = Map<string, Sample[]>;

const push = (m: Series, k: string, s: Sample) => {
  let a = m.get(k);
  if (!a) m.set(k, (a = []));
  // same capture time from another camera: the pipeline's latest output wins
  if (s.cam === undefined && a.length && a[a.length - 1].t === s.t) a[a.length - 1] = s;
  else a.push(s);
};

// ---------------------------------------------------------------- math

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const rms = (v: number[]) => (v.length ? Math.sqrt(v.reduce((a, b) => a + b * b, 0) / v.length) : NaN);
const pct = (v: number[], p: number) => {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};
const circMedian = (w: number[]) => {
  const c = median(w.map(Math.cos));
  const s = median(w.map(Math.sin));
  return Math.atan2(s, c);
};

/** Value of a series at time t (linear), null if no samples within maxGap around t. */
function at(s: Sample[], t: number, maxGap = 0.1): Sample | null {
  if (!s.length || t < s[0].t || t > s[s.length - 1].t) return null;
  let lo = 0;
  let hi = s.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (s[mid].t <= t) lo = mid; else hi = mid;
  }
  const a = s[lo];
  const b = s[hi];
  if (b.t - a.t > maxGap) return null;
  const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  return {
    t,
    x: a.x + k * (b.x - a.x),
    y: a.y + k * (b.y - a.y),
    w: a.w + k * wrap(b.w - a.w),
    vx: (a.vx ?? 0) + k * ((b.vx ?? 0) - (a.vx ?? 0)),
    vy: (a.vy ?? 0) + k * ((b.vy ?? 0) - (a.vy ?? 0)),
  };
}

// ---------------------------------------------------------------- one log

const WINDOW_S = 1.0;
const STILL_MM = 10;
const STILL_DEG = 2;
const JUMP_MPS = 5;

interface MethodStats {
  stillPosRmsMm: number;
  stillPosP99Mm: number;
  stillAngRmsDeg: number;
  stillSpeedRmsMmS: number | null;
  jumps: number;
  wheelsRmseMS: number | null;
  wheelsLagMs: number | null;
}

interface LogResult {
  file: string;
  durationS: number;
  visionPackets: number;
  detections: number;
  robots: number;
  cameras: number[];
  stillWindows: number;
  crossCamMm: { pairs: number; mean: number; p95: number };
  isolatedDetections: number;
  filter: { rejected: number; restarted: number; stale: number };
  raw: MethodStats;
  off: MethodStats;
  on: MethodStats;
  test: null | {
    id: string;
    robotId: number;
    off: TestVision | null;
    on: TestVision | null;
  };
}

interface TestVision {
  lagMs: number;
  coveragePct: number;
  odomRmseM: number | null;
  odomHeadingRmsDeg: number | null;
  sigmaEvn: number | null;
  evnMaxSs: number | null;
}

function evaluate(file: string): LogResult {
  const raw: Series = new Map();
  const off: Series = new Map();
  const on: Series = new Map();
  const fieldOff = new FieldRegistry();
  const fieldOn = new FieldRegistry();
  fieldOn.setFilter(true);
  const feedback = new Map<number, Array<{ t: number; speed: number }>>();
  const cams = new Set<number>();
  let packets = 0;
  let detections = 0;
  let t0 = Infinity;
  let t1 = -Infinity;

  for (const rec of records(file)) {
    t0 = Math.min(t0, rec.t);
    t1 = Math.max(t1, rec.t);
    if (rec.type === 4) {
      try {
        const fb = Feedback.decode(rec.payload) as unknown as { id?: number; vx?: number; vy?: number };
        const id = Number(fb.id ?? 0);
        if (!feedback.has(id)) feedback.set(id, []);
        feedback.get(id)!.push({ t: rec.t, speed: Math.hypot(Number(fb.vx ?? 0), Number(fb.vy ?? 0)) });
      } catch { /* skip */ }
      continue;
    }
    if (rec.type !== 1) continue;
    let pkt: {
      detection?: {
        camera_id?: number; t_capture?: number; t_sent?: number;
        robots_blue?: Array<{ robot_id?: number; x?: number; y?: number; orientation?: number }>;
        robots_yellow?: Array<{ robot_id?: number; x?: number; y?: number; orientation?: number }>;
      };
    };
    try {
      pkt = Vision.toObject(Vision.decode(rec.payload), { defaults: true }) as typeof pkt;
    } catch {
      continue;
    }
    packets++;
    const ms = rec.t * 1000;
    fieldOff.ingest(pkt as never, ms);
    fieldOn.ingest(pkt as never, ms);
    const det = pkt.detection;
    if (!det) continue;
    const cam = Number(det.camera_id ?? 0);
    cams.add(cam);
    // PC clock of the capture (same convention as testLog.ts)
    const delay = det.t_sent && det.t_capture ? Math.max(0, Math.min(0.5, det.t_sent - det.t_capture)) : 0;
    const t = rec.t - delay;
    const seen = new Set<string>();
    for (const [tm, list] of [["blue", det.robots_blue], ["yellow", det.robots_yellow]] as const) {
      for (const r of list ?? []) {
        const key = `${tm}-${Number(r.robot_id ?? 0)}`;
        push(raw, key, { t, x: Number(r.x ?? 0), y: Number(r.y ?? 0), w: Number(r.orientation ?? 0), cam });
        seen.add(key);
        detections++;
      }
    }
    for (const [series, field] of [[off, fieldOff], [on, fieldOn]] as const) {
      for (const r of field.view(Infinity, ms).robots) {
        const key = `${r.team}-${r.id}`;
        if (seen.has(key)) push(series, key, { t, x: r.x, y: r.y, w: r.orientation, vx: r.vx, vy: r.vy });
      }
    }
  }
  for (const s of raw.values()) s.sort((a, b) => a.t - b.t);

  // ---- cross-camera disagreement and isolated detections (raw data quality)
  const cross: number[] = [];
  let isolated = 0;
  for (const s of raw.values()) {
    for (let i = 0; i < s.length; i++) {
      for (let j = i + 1; j < s.length && s[j].t - s[i].t < 0.005; j++) {
        if (s[j].cam !== s[i].cam) cross.push(Math.hypot(s[j].x - s[i].x, s[j].y - s[i].y));
      }
      const prev = i > 0 ? s[i].t - s[i - 1].t : Infinity;
      const next = i < s.length - 1 ? s[i + 1].t - s[i].t : Infinity;
      if (prev > 0.2 && next > 0.2) isolated++;
    }
  }

  // ---- stationary windows, judged on raw medians only
  interface Win { key: string; from: number; to: number; x: number; y: number; w: number }
  const windows: Win[] = [];
  for (const [key, s] of raw) {
    let i = 0;
    while (i < s.length) {
      const from = s[i].t;
      let j = i;
      while (j < s.length && s[j].t < from + WINDOW_S) j++;
      const win = s.slice(i, j);
      i = j;
      if (win.length < 20) continue;
      const third = Math.max(3, Math.floor(win.length / 3));
      const a = win.slice(0, third);
      const b = win.slice(-third);
      const dPos = Math.hypot(median(a.map((p) => p.x)) - median(b.map((p) => p.x)), median(a.map((p) => p.y)) - median(b.map((p) => p.y)));
      const dAng = Math.abs(wrap(circMedian(a.map((p) => p.w)) - circMedian(b.map((p) => p.w)))) * 180 / Math.PI;
      if (dPos > STILL_MM || dAng > STILL_DEG) continue;
      windows.push({ key, from, to: win[win.length - 1].t, x: median(win.map((p) => p.x)), y: median(win.map((p) => p.y)), w: circMedian(win.map((p) => p.w)) });
    }
  }

  // ---- wheels reference: our team, robots with feedback
  const ours = [...feedback.entries()].filter(([id, f]) => f.length > 50 && raw.has(`${team}-${id}`));

  const methodStats = (series: Series, hasVel: boolean): MethodStats => {
    const pos: number[] = [];
    const ang: number[] = [];
    const spd: number[] = [];
    for (const w of windows) {
      for (const p of series.get(w.key) ?? []) {
        if (p.t < w.from || p.t > w.to) continue;
        pos.push(Math.hypot(p.x - w.x, p.y - w.y));
        ang.push(wrap(p.w - w.w) * 180 / Math.PI);
        if (hasVel) spd.push(Math.hypot(p.vx ?? 0, p.vy ?? 0));
      }
    }
    let jumps = 0;
    for (const s of series.values()) {
      for (let i = 1; i < s.length; i++) {
        const dt = s[i].t - s[i - 1].t;
        if (dt > 0.005 && dt < 0.2 && Math.hypot(s[i].x - s[i - 1].x, s[i].y - s[i - 1].y) / 1000 / dt > JUMP_MPS) jumps++;
      }
    }
    // vision speed vs encoder speed, best lag per method
    let wheelsRmse: number | null = null;
    let wheelsLag: number | null = null;
    if (hasVel && ours.length) {
      for (let lag = -0.1; lag <= 0.3 + 1e-9; lag += 0.01) {
        const err: number[] = [];
        for (const [id, fbs] of ours) {
          const s = series.get(`${team}-${id}`) ?? [];
          for (const f of fbs) {
            const v = at(s, f.t + lag);
            if (v) err.push(Math.hypot(v.vx ?? 0, v.vy ?? 0) / 1000 - f.speed);
          }
        }
        if (err.length < 50) continue;
        const e = rms(err);
        if (wheelsRmse === null || e < wheelsRmse) {
          wheelsRmse = e;
          wheelsLag = lag * 1000;
        }
      }
    }
    return {
      stillPosRmsMm: rms(pos),
      stillPosP99Mm: pct(pos, 99),
      stillAngRmsDeg: rms(ang),
      stillSpeedRmsMmS: hasVel ? rms(spd) : null,
      jumps,
      wheelsRmseMS: wheelsRmse,
      wheelsLagMs: wheelsLag,
    };
  };

  // ---- test report metrics, when the log is a test run
  const id = path.basename(file, ".rlog");
  let test: LogResult["test"] = null;
  if (path.resolve(logsRoot(file)) === path.resolve(process.env.TELEMETRY_LOGS_DIR!) && readSidecar(id)) {
    const pick = (filter: boolean): TestVision | null => {
      try {
        const a = analyzeLog(id, undefined, undefined, { filter });
        const v = a.vision;
        if (!v) return null;
        return {
          lagMs: v.lagMs,
          coveragePct: v.coveragePct,
          odomRmseM: v.odometryVsVision?.rmse ?? null,
          odomHeadingRmsDeg: v.odometryVsVision?.headingRmsDeg ?? null,
          sigmaEvn: v.sigmaEvn,
          evnMaxSs: v.evnMaxSs,
        };
      } catch {
        return null;
      }
    };
    const robotId = readSidecar(id)!.robotId;
    test = { id, robotId, off: pick(false), on: pick(true) };
  }

  return {
    file,
    durationS: t1 - t0,
    visionPackets: packets,
    detections,
    robots: raw.size,
    cameras: [...cams].sort((a, b) => a - b),
    stillWindows: windows.length,
    crossCamMm: { pairs: cross.length, mean: cross.length ? cross.reduce((a, b) => a + b, 0) / cross.length : NaN, p95: pct(cross, 95) },
    isolatedDetections: isolated,
    filter: { rejected: fieldOn.filterStats.rejected, restarted: fieldOn.filterStats.restarted, stale: fieldOn.filterStats.stale },
    raw: methodStats(raw, false),
    off: methodStats(off, true),
    on: methodStats(on, true),
    test,
  };
}

// ---------------------------------------------------------------- report

const f = (v: number | null | undefined, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? "—" : v.toFixed(d));
const change = (a: number | null | undefined, b: number | null | undefined) =>
  a === null || a === undefined || b === null || b === undefined || !Number.isFinite(a) || !Number.isFinite(b) || a === 0
    ? "—"
    : `${b <= a ? "" : "+"}${(100 * (b / a - 1)).toFixed(0)}%`;

function table(rows: Array<[string, number | null, number | null, number | null, number]>) {
  console.log(`  ${"metric".padEnd(34)}${"raw".padStart(10)}${"OFF".padStart(10)}${"ON".padStart(10)}${"ON×OFF".padStart(9)}`);
  for (const [name, r, a, b, d] of rows) {
    console.log(`  ${name.padEnd(34)}${f(r, d).padStart(10)}${f(a, d).padStart(10)}${f(b, d).padStart(10)}${change(a, b).padStart(9)}`);
  }
}

const results: LogResult[] = [];
for (const file of files) {
  let r: LogResult;
  try {
    r = evaluate(file);
  } catch (e) {
    console.log(`\n${path.basename(file)}: skipped (${(e as Error).message})`);
    continue;
  }
  results.push(r);
  console.log(`\n== ${path.basename(file)}  (${r.durationS.toFixed(0)} s, ${r.visionPackets} vision pkts, ${r.robots} robots, cams ${r.cameras.join(",") || "—"})`);
  if (!r.visionPackets) {
    console.log("  no vision in this log");
    continue;
  }
  console.log(`  raw quality: cross-camera disagreement ${f(r.crossCamMm.mean)} mm (p95 ${f(r.crossCamMm.p95)}, ${r.crossCamMm.pairs} pairs), isolated detections ${r.isolatedDetections}`);
  console.log(`  filter: rejected ${r.filter.rejected}, restarted ${r.filter.restarted}, stale ${r.filter.stale}; stationary windows ${r.stillWindows}`);
  table([
    ["still: position RMS (mm)", r.raw.stillPosRmsMm, r.off.stillPosRmsMm, r.on.stillPosRmsMm, 1],
    ["still: position p99 (mm)", r.raw.stillPosP99Mm, r.off.stillPosP99Mm, r.on.stillPosP99Mm, 1],
    ["still: orientation RMS (deg)", r.raw.stillAngRmsDeg, r.off.stillAngRmsDeg, r.on.stillAngRmsDeg, 2],
    ["still: speed RMS, truth 0 (mm/s)", null, r.off.stillSpeedRmsMmS, r.on.stillSpeedRmsMmS, 0],
    [`jumps > ${JUMP_MPS} m/s (count)`, r.raw.jumps, r.off.jumps, r.on.jumps, 0],
    [`speed vs wheels RMSE (m/s), ${team}`, null, r.off.wheelsRmseMS, r.on.wheelsRmseMS, 3],
    ["  best lag (ms)", null, r.off.wheelsLagMs, r.on.wheelsLagMs, 0],
  ]);
  if (r.test) {
    const { off, on } = r.test;
    console.log(`  test run (robot ${r.test.robotId}) — report vision metrics:`);
    console.log(`  ${"metric".padEnd(34)}${"".padStart(10)}${"OFF".padStart(10)}${"ON".padStart(10)}${"ON×OFF".padStart(9)}`);
    const line = (name: string, a: number | null | undefined, b: number | null | undefined, d: number) =>
      console.log(`  ${name.padEnd(34)}${"".padStart(10)}${f(a, d).padStart(10)}${f(b, d).padStart(10)}${change(a, b).padStart(9)}`);
    line("odometry × vision RMSE (m)", off?.odomRmseM, on?.odomRmseM, 3);
    line("odometry × vision heading (deg)", off?.odomHeadingRmsDeg, on?.odomHeadingRmsDeg, 2);
    line("σ_evn (m/s)", off?.sigmaEvn, on?.sigmaEvn, 3);
    line("|evn| max steady (m/s)", off?.evnMaxSs, on?.evnMaxSs, 3);
    line("vision lag (ms)", off?.lagMs, on?.lagMs, 0);
    line("coverage (%)", off?.coveragePct, on?.coveragePct, 1);
  }
}

// pooled summary, weighted by log (median of per-log values)
if (results.length > 1) {
  const med = (pick: (r: LogResult) => number | null) => {
    const v = results.map(pick).filter((x): x is number => x !== null && Number.isFinite(x));
    return v.length ? median(v) : null;
  };
  console.log(`\n== median over ${results.length} logs`);
  table([
    ["still: position RMS (mm)", med((r) => r.raw.stillPosRmsMm), med((r) => r.off.stillPosRmsMm), med((r) => r.on.stillPosRmsMm), 1],
    ["still: orientation RMS (deg)", med((r) => r.raw.stillAngRmsDeg), med((r) => r.off.stillAngRmsDeg), med((r) => r.on.stillAngRmsDeg), 2],
    ["still: speed RMS, truth 0 (mm/s)", null, med((r) => r.off.stillSpeedRmsMmS), med((r) => r.on.stillSpeedRmsMmS), 0],
    [`jumps > ${JUMP_MPS} m/s (count)`, med((r) => r.raw.jumps), med((r) => r.off.jumps), med((r) => r.on.jumps), 0],
    ["speed vs wheels RMSE (m/s)", null, med((r) => r.off.wheelsRmseMS), med((r) => r.on.wheelsRmseMS), 3],
    ["odometry × vision RMSE (m)", null, med((r) => r.test?.off?.odomRmseM ?? null), med((r) => r.test?.on?.odomRmseM ?? null), 3],
    ["σ_evn (m/s)", null, med((r) => r.test?.off?.sigmaEvn ?? null), med((r) => r.test?.on?.sigmaEvn ?? null), 3],
  ]);
}

if (jsonOut) {
  fs.writeFileSync(jsonOut, JSON.stringify(results, null, 2));
  console.log(`\nwrote ${jsonOut}`);
}
