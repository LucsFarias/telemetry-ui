/**
 * testLog.ts
 * Transforma o feedback (tipo 4) e os comandos enviados (tipo 5) de um robô em um .rlog
 * nas linhas das métricas (um pacote de feedback por linha, com o comando da hora), e
 * lê/grava o sidecar de cada teste (testRunner.ts): logs/tests/<id do log>.json com o
 * início exato de cada passo.
 *
 * Without a sidecar (manual or external recordings) the steps come from the recorded
 * command changes; leading zero commands count as warm-up.
 */

import fs from "node:fs";
import path from "node:path";
import { LOGS_DIR, logPath } from "./recorder";
import { loadFeedbackType, loadWrapperMessageType } from "./proto";
import { loadVisionWrapperType } from "./visionProto";
import { getSettings, type TeamColor } from "./settings";
import { analyze, type Cmd, type Row } from "./metrics";
import { VisionTracker, type FilterStats } from "./visionFilter";

export interface VisionOptions {
  /** Run the detections through the Kalman vision filter (default: the Settings toggle). */
  filter?: boolean;
}

export const TESTS_DIR = path.join(LOGS_DIR, "tests");
const VISION = 1;
const FEEDBACK = 4;
const COMMAND = 5;
// vision: a camera sample is used only if its neighbours are this close in time
const VISION_MAX_GAP_S = 0.1;
// window analyzed for a test run: runner warm-up before the first step, small margin after the tail
const WARMUP_WINDOW_S = 1.0;
const TAIL_MARGIN_S = 0.2;
// no command for this robot for longer than this = zero (the sender repeats at 100 Hz)
const COMMAND_STALE_S = 0.15;

export interface TestStepRecord {
  start: number; // unix seconds (same clock as the .rlog timestamps)
  vx: number;
  vy: number;
  w: number;
  durationMs: number;
}

export interface TestSidecar {
  robotId: number;
  team?: TeamColor; // vision color of the robot (default: the UI team setting)
  profile: string;
  factor: number;
  feedbackPeriodMs: number;
  repetition?: number;
  firmware?: string; // firmware/branch tag typed on the Testing page (for branch comparisons)
  steps: TestStepRecord[]; // the profile steps plus the final zero tail step
  createdAt: number;
}

const SAFE_ID = /^[\w.-]+$/;

function sidecarPath(id: string): string | null {
  return SAFE_ID.test(id) ? path.join(TESTS_DIR, `${id}.json`) : null;
}

export function writeSidecar(id: string, sidecar: TestSidecar): void {
  const p = sidecarPath(id);
  if (!p) return;
  fs.mkdirSync(TESTS_DIR, { recursive: true });
  fs.writeFileSync(p, JSON.stringify(sidecar, null, 2));
}

export function readSidecar(id: string): TestSidecar | null {
  const p = sidecarPath(id);
  if (!p || !fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as TestSidecar;
  } catch {
    return null;
  }
}

export function deleteSidecar(id: string): void {
  const p = sidecarPath(id);
  if (p) try { fs.unlinkSync(p); } catch { /* ignore */ }
}

function* records(file: string): Generator<{ t: number; type: number; payload: Buffer }> {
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

export interface LogRows {
  robotId: number;
  team: TeamColor;
  robots: Array<{ id: number; feedback: number }>;
  rows: Row[];
  sidecar: TestSidecar | null;
  vision: { samples: number; cameras: number[]; filtered: boolean; filter?: FilterStats };
}

interface VisionSample {
  t: number; // capture time on the PC clock: record time minus the vision's own t_sent - t_capture
  x: number; // m, field frame
  y: number;
  w: number; // rad
}

/** Robot pose from the vision at time t: each camera interpolated, then averaged
 * (cameras overlap at the field middle). null when no camera has the robot around t. */
function visionAt(byCamera: Map<number, VisionSample[]>, t: number): [number, number, number] | null {
  let sx = 0, sy = 0, sc = 0, ss = 0, n = 0;
  for (const samples of byCamera.values()) {
    let lo = 0, hi = samples.length - 1;
    if (hi < 0 || t < samples[0].t || t > samples[hi].t) continue;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].t <= t) lo = mid; else hi = mid;
    }
    const a = samples[lo], b = samples[hi];
    if (b.t - a.t > VISION_MAX_GAP_S) continue;
    const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
    const dw = Math.atan2(Math.sin(b.w - a.w), Math.cos(b.w - a.w));
    const w = a.w + k * dw;
    sx += a.x + k * (b.x - a.x);
    sy += a.y + k * (b.y - a.y);
    sc += Math.cos(w);
    ss += Math.sin(w);
    n++;
  }
  return n ? [sx / n, sy / n, Math.atan2(ss, sc)] : null;
}

/** All cameras through the Kalman filter, as one series (key -1) for visionAt(). */
function filterVision(byCamera: Map<number, VisionSample[]>): { series: Map<number, VisionSample[]>; stats: FilterStats } {
  const all = [...byCamera.values()].flat().sort((a, b) => a.t - b.t);
  const tracker = new VisionTracker();
  const out: VisionSample[] = [];
  for (const s of all) {
    const { pose } = tracker.update("robot", s.t, s.x, s.y, s.w);
    if (!pose) continue;
    const sample = { t: s.t, x: pose.x, y: pose.y, w: pose.w };
    if (out.length && out[out.length - 1].t === s.t) out[out.length - 1] = sample; // same frame, other camera
    else out.push(sample);
  }
  return { series: new Map([[-1, out]]), stats: tracker.stats };
}

/** Metrics rows for one robot (default: the sidecar's robot, else the one with most feedback). */
export function rowsFromLog(id: string, robotId?: number, team?: TeamColor, opts: VisionOptions = {}): LogRows {
  const useFilter = opts.filter ?? getSettings().visionFilter;
  const file = logPath(id);
  if (!file) throw new Error("log not found");
  const sidecar = readSidecar(id);
  const color: TeamColor = team ?? sidecar?.team ?? getSettings().team;
  const Feedback = loadFeedbackType();
  const Wrapper = loadWrapperMessageType();
  const Vision = loadVisionWrapperType();

  const counts = new Map<number, number>();
  for (const rec of records(file)) {
    if (rec.type !== FEEDBACK) continue;
    try {
      const fid = Number((Feedback.decode(rec.payload) as unknown as { id?: number }).id ?? 0);
      counts.set(fid, (counts.get(fid) ?? 0) + 1);
    } catch { /* skip malformed */ }
  }
  const robots = [...counts.entries()].map(([rid, feedback]) => ({ id: rid, feedback })).sort((a, b) => a.id - b.id);
  const rid = robotId ?? sidecar?.robotId ?? [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (rid === undefined) return { robotId: -1, team: color, robots, rows: [], sidecar, vision: { samples: 0, cameras: [], filtered: useFilter } };

  // command timeline for this robot: (time, command) at every change, zero when stale
  const timeline: Array<{ t: number; cmd: Cmd }> = [];
  let lastCmdT = -Infinity;
  const push = (t: number, cmd: Cmd) => {
    const prev = timeline[timeline.length - 1];
    if (!prev || prev.cmd[0] !== cmd[0] || prev.cmd[1] !== cmd[1] || prev.cmd[2] !== cmd[2]) timeline.push({ t, cmd });
  };
  const feedback: Array<{ t: number; fb: Record<string, unknown> }> = [];
  const byCamera = new Map<number, VisionSample[]>();
  let visionSamples = 0;
  for (const rec of records(file)) {
    if (rec.type === VISION) {
      try {
        const det = (Vision.decode(rec.payload) as unknown as {
          detection?: {
            camera_id?: number; t_capture?: number; t_sent?: number;
            robots_blue?: Array<{ robot_id?: number; x: number; y: number; orientation?: number }>;
            robots_yellow?: Array<{ robot_id?: number; x: number; y: number; orientation?: number }>;
          };
        }).detection;
        const robot = (color === "yellow" ? det?.robots_yellow : det?.robots_blue)?.find((r) => Number(r.robot_id) === rid);
        if (det && robot && robot.orientation !== undefined) {
          const delay = det.t_sent && det.t_capture ? Math.max(0, Math.min(0.5, det.t_sent - det.t_capture)) : 0;
          const cam = Number(det.camera_id ?? 0);
          if (!byCamera.has(cam)) byCamera.set(cam, []);
          byCamera.get(cam)!.push({ t: rec.t - delay, x: robot.x / 1000, y: robot.y / 1000, w: robot.orientation });
          visionSamples++;
        }
      } catch { /* skip malformed */ }
    } else if (rec.type === COMMAND) {
      try {
        const msg = Wrapper.toObject(Wrapper.decode(rec.payload), { defaults: true }) as {
          command?: { speed?: Array<{ id?: number; vx?: number; vy?: number; w?: number }> };
        };
        const sp = msg.command?.speed?.find((s) => Number(s.id) === rid);
        if (sp) {
          if (rec.t - lastCmdT > COMMAND_STALE_S && lastCmdT > -Infinity) push(lastCmdT + COMMAND_STALE_S, [0, 0, 0]);
          push(rec.t, [Number(sp.vx ?? 0), Number(sp.vy ?? 0), Number(sp.w ?? 0)]);
          lastCmdT = rec.t;
        }
      } catch { /* skip malformed */ }
    } else if (rec.type === FEEDBACK) {
      try {
        const fb = Feedback.toObject(Feedback.decode(rec.payload), { defaults: true }) as Record<string, unknown>;
        if (Number(fb.id) === rid) feedback.push({ t: rec.t, fb });
      } catch { /* skip malformed */ }
    }
  }
  // after the last command the robot gets nothing, i.e. zero
  if (lastCmdT > -Infinity) push(lastCmdT + COMMAND_STALE_S, [0, 0, 0]);

  // test runs: only the run's own window (warm-up, steps, tail); a recording resumed later
  // on the Log page would otherwise add unrelated minutes
  if (sidecar?.steps.length) {
    const last = sidecar.steps[sidecar.steps.length - 1];
    const from = sidecar.steps[0].start - WARMUP_WINDOW_S;
    const to = last.start + last.durationMs / 1000 + TAIL_MARGIN_S;
    const inside = feedback.filter((x) => x.t >= from && x.t <= to);
    feedback.length = 0;
    feedback.push(...inside);
  }

  let k = 0;
  let current: Cmd = [0, 0, 0];
  let stepIdx = -1;
  let stepStart = 0;
  let timelineStep = -1;
  const rows: Row[] = [];
  for (const { t, fb } of feedback) {
    while (k < timeline.length && timeline[k].t <= t) {
      current = timeline[k].cmd;
      k++;
    }
    if (sidecar) {
      // exact steps from the runner; before the first step = warm-up. The command is the
      // step's own: a feedback right after a step change may still precede the first
      // command packet of that step in the log.
      let s = -1;
      for (let i = 0; i < sidecar.steps.length; i++) if (sidecar.steps[i].start <= t) s = i;
      stepIdx = s;
      stepStart = s >= 0 ? sidecar.steps[s].start : 0;
      current = s >= 0 ? [sidecar.steps[s].vx, sidecar.steps[s].vy, sidecar.steps[s].w] : [0, 0, 0];
    } else {
      // steps = command changes, leading zeros are warm-up
      const idx = k - 1;
      if (idx >= 0 && idx !== timelineStep) {
        const moving = current.some((v) => v !== 0);
        if (stepIdx >= 0 || moving) {
          stepIdx += 1;
          stepStart = timeline[idx].t;
        }
        timelineStep = idx;
      }
    }
    const row: Row = { pc_time: t };
    for (const [key, value] of Object.entries(fb)) row[key] = typeof value === "boolean" ? (value ? 1 : 0) : Number(value) || 0;
    row.cmd_vx = current[0];
    row.cmd_vy = current[1];
    row.cmd_w = current[2];
    row.step_index = stepIdx;
    row.step_start = stepStart;
    rows.push(row);
  }
  // vision pose at each feedback time (field frame, m and rad); vision_valid = 0 when unseen
  for (const samples of byCamera.values()) samples.sort((a, b) => a.t - b.t);
  const filtered = useFilter && visionSamples ? filterVision(byCamera) : null;
  if (visionSamples) {
    for (const row of rows) {
      const v = visionAt(filtered?.series ?? byCamera, row.pc_time);
      row.vision_valid = v ? 1 : 0;
      row.vision_x = v ? v[0] : 0;
      row.vision_y = v ? v[1] : 0;
      row.vision_w = v ? v[2] : 0;
    }
  }
  return {
    robotId: rid, team: color, robots, rows, sidecar,
    vision: {
      samples: visionSamples,
      cameras: [...byCamera.keys()].sort((a, b) => a - b),
      filtered: useFilter,
      ...(filtered ? { filter: filtered.stats } : {}),
    },
  };
}

export function analyzeLog(id: string, robotId?: number, team?: TeamColor, opts: VisionOptions = {}) {
  const { robotId: rid, team: color, robots, rows, sidecar, vision } = rowsFromLog(id, robotId, team, opts);
  return { id, robotId: rid, team: color, robots, sidecar, visionSource: vision, ...analyze(rows) };
}

/** As linhas das métricas em CSV (campos do Feedback + comando + passo + visão), para análise offline. */
export function metricsCsv(id: string, robotId?: number, team?: TeamColor, opts: VisionOptions = {}): string {
  const { rows } = rowsFromLog(id, robotId, team, opts);
  if (!rows.length) return "";
  const feedbackCols = loadFeedbackType().fieldsArray.map((f) => f.name);
  const cols = ["pc_time", ...feedbackCols, "cmd_vx", "cmd_vy", "cmd_w", "step_index", "step_start"];
  if ("vision_valid" in rows[0]) cols.push("vision_valid", "vision_x", "vision_y", "vision_w");
  const boolCols = new Set(loadFeedbackType().fieldsArray.filter((f) => f.type === "bool").map((f) => f.name));
  const cell = (c: string, v: number) => (boolCols.has(c) ? (v ? "True" : "False") : String(v ?? 0));
  return [cols.join(","), ...rows.map((r) => cols.map((c) => cell(c, r[c])).join(","))].join("\n") + "\n";
}
