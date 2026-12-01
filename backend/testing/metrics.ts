/**
 * metrics.ts
 * Métricas comandado × real de um robô em uma gravação. As definições estão em
 * ssl-embedded docs/metrics.md: nível 0 qualidade dos dados, nível 1 rodas, nível 2
 * velocidade do corpo (Al Mamun 2018, Tabela 4), IMU (giro parado e giro × rodas),
 * nível 3 caminho comando × odometria e, com visão, comando × visão e odometria × visão.
 *
 * Cada linha é um pacote de feedback (pc_time em s, nomes dos campos do Feedback,
 * cmd_vx/cmd_vy/cmd_w, step_index/step_start). As mesmas linhas podem ser exportadas em
 * CSV (GET /api/log/metrics-csv/:id) para análise offline.
 */

export type Row = Record<string, number>;
export type Cmd = [number, number, number];

// firmware constants (docs/metrics.md section 2)
const WHEEL_RESOLUTION = 0.383; // rad/s per encoder count
const PWM_MAX = 80; // STD_MAX_PWM_ALLOWED
const MIN_JUDGED_WHEEL = 5.0; // rad/s: below this the resolution dominates the wheel error
const MIN_JUDGED_SPEED = 0.05; // m/s
const MIN_JUDGED_W = 0.5; // rad/s
const MIN_PATH_SIZE = 0.05; // m
const REST_AFTER_MOVE_S = 0.5;
export const LOW_RATE_HZ = 50;
const INTEGRATION_DT = 0.005;

export type Verdict = "ok" | "warn" | "fail" | "info";

// [ok limit, warn limit]: |value| <= ok is ok, <= warn is warn, otherwise fail
export const LIMITS: Record<string, [number, number]> = {
  lost_pct: [0, 2],
  wheel_ss_pct: [5, 10],
  wheel_settle_s: [0.2, 0.5],
  wheel_overshoot_pct: [10, 25],
  wheel_sat_pct: [0, 5],
  pwm_rest: [2, 5],
  wheel_asym_pct: [3, 6],
  sigma_evn: [0.03, 0.06],
  evn_max_ss: [0.1, 0.2],
  speed_gain_pct: [5, 10],
  direction_deg: [2, 5],
  w_gain_pct: [5, 10],
  pos_rmse: [0.05, 0.1],
  pos_max: [0.08, 0.15],
  dev_x_pct: [5, 10],
  dev_y_pct: [5, 10],
  pos_mean_pct: [2, 5],
  heading_deg: [3, 8],
  final_err: [0.05, 0.1],
  per_meter_pct: [2, 5],
  gyro_bias_dps: [0.05, 0.2],
  gyro_drift_dpm: [0.5, 2],
  odom_drift_mm_min: [1, 10],
  wheels_vs_gyro_pct: [3, 8],
  gyro_vs_cmd_pct: [5, 10],
  // with vision (provisional, like the rest until the baseline)
  odom_vision_rmse: [0.03, 0.06],
  odom_scale_pct: [2, 5],
  real_vs_cmd_pct: [5, 10],
  real_vs_wheels_pct: [3, 8],
  yaw_dps: [2, 5],
};

export function verdict(name: string, value: number | null | undefined): Verdict {
  if (value == null || !Number.isFinite(value) || !(name in LIMITS)) return "info";
  const [ok, warn] = LIMITS[name];
  const v = Math.abs(value);
  return v <= ok + 1e-12 ? "ok" : v <= warn ? "warn" : "fail";
}

const mean = (v: number[]): number | null => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const pstdev = (v: number[]): number => {
  const m = mean(v) ?? 0;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
};
const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const deg = (r: number): number => (r * 180) / Math.PI;
const norm = (x: number, y: number): number => Math.hypot(x, y);
const get = (r: Row, k: string): number => r[k] ?? 0;
const cmdOf = (r: Row): Cmd => [get(r, "cmd_vx"), get(r, "cmd_vy"), get(r, "cmd_w")];
const sameCmd = (a: Cmd, b: Cmd): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const isMoving = (c: Cmd): boolean => norm(c[0], c[1]) > 1e-9 || Math.abs(c[2]) > 1e-9;

// ---------------------------------------------------------------- segments

export interface Segment {
  index: number;
  start: number;
  end: number;
  cmd: Cmd;
  rows: Row[];
}

const duration = (s: Segment): number => s.end - s.start;
const steadyRows = (s: Segment): Row[] => {
  const half = s.start + duration(s) / 2;
  return s.rows.filter((r) => r.pc_time >= half);
};

/** Profile steps. Uses step_index/step_start when present (exact start), otherwise the
 * command changes (start late by up to one feedback period). */
export function segments(rows: Row[]): { segs: Segment[]; exact: boolean } {
  const exact = rows.length > 0 && "step_index" in rows[0];
  const segs: Segment[] = [];
  for (const row of rows) {
    if (exact) {
      const index = Math.trunc(row.step_index);
      if (index < 0) continue;
      if (!segs.length || segs[segs.length - 1].index !== index) {
        segs.push({ index, start: row.step_start, end: row.step_start, cmd: cmdOf(row), rows: [] });
      }
    } else {
      const cmd = cmdOf(row);
      if (!segs.length || !sameCmd(segs[segs.length - 1].cmd, cmd)) {
        if (!segs.length && !isMoving(cmd)) continue; // zeros before the first step = warm-up
        segs.push({ index: segs.length, start: row.pc_time, end: row.pc_time, cmd, rows: [] });
      }
    }
    segs[segs.length - 1].rows.push(row);
  }
  for (let i = 0; i + 1 < segs.length; i++) segs[i].end = segs[i + 1].start;
  if (segs.length) {
    const last = segs[segs.length - 1];
    last.end = last.rows[last.rows.length - 1].pc_time;
  }
  return { segs, exact };
}

// ---------------------------------------------------------------- level 0

export function quality(rows: Row[]) {
  const times = rows.map((r) => r.pc_time);
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  const span = times.length > 1 ? times[times.length - 1] - times[0] : 0;
  const rate = span > 0 ? (times.length - 1) / span : 0;
  const counts = rows.map((r) => Math.trunc(get(r, "feedback_count")));
  const wrapAt = counts.length && Math.max(...counts) <= 255 ? 256 : null; // old firmware: 8-bit counter
  let lost = 0;
  for (let i = 1; i < counts.length; i++) {
    const raw = counts[i] - counts[i - 1];
    const diff = wrapAt ? ((raw % wrapAt) + wrapAt) % wrapAt : raw;
    if (diff > 1) lost += diff - 1;
  }
  const period = rate > 0 ? 1 / rate : 0;
  const maxGap = gaps.length ? Math.max(...gaps) : 0;
  return {
    samples: rows.length,
    durationS: span,
    rateHz: rate,
    rateVerdict: (rate >= 9 ? "ok" : rate >= 5 ? "warn" : "fail") as Verdict,
    maxGapMs: maxGap * 1000,
    gapVerdict: (maxGap <= 3 * period ? "ok" : maxGap <= 5 * period ? "warn" : "fail") as Verdict,
    lostPct: (100 * lost) / (lost + rows.length || 1),
    odometryActive: rows.some((r) => get(r, "odometry_active")),
    imuActive: rows.some((r) => get(r, "imu_active")),
  };
}

// ---------------------------------------------------------------- level 1

export interface WheelStep {
  target: number;
  measured: number;
  rms: number;
  pwmMean: number | null;
  satPct: number;
  judged: boolean;
  ssPct: number | null;
  settleS: number | null;
  overshootPct: number | null;
}

function wheelStep(seg: Segment, wheel: number): WheelStep | null {
  const d = `d_speed_m${wheel}`;
  const c = `c_speed_m${wheel}`;
  const p = `pwm_m${wheel}`;
  const steady = steadyRows(seg);
  const target = mean(steady.map((r) => get(r, d)));
  if (target === null) return null;
  const measured = mean(steady.map((r) => get(r, c))) as number;
  const result: WheelStep = {
    target,
    measured,
    rms: Math.sqrt(mean(seg.rows.map((r) => (get(r, c) - get(r, d)) ** 2)) ?? 0),
    pwmMean: mean(steady.map((r) => Math.abs(get(r, p)))),
    satPct: (100 * seg.rows.filter((r) => Math.abs(get(r, p)) >= 0.95 * PWM_MAX).length) / seg.rows.length,
    judged: Math.abs(target) >= MIN_JUDGED_WHEEL,
    ssPct: null,
    settleS: null,
    overshootPct: null,
  };
  if (!result.judged) return result;
  result.ssPct = (100 * (measured - target)) / Math.abs(target);
  // settling and overshoot are relative to the wheel's own final value
  const band = Math.max(0.05 * Math.abs(measured), 2 * WHEEL_RESOLUTION);
  let lastOut: number | null = null;
  seg.rows.forEach((r, i) => {
    if (Math.abs(get(r, c) - measured) > band) lastOut = i;
  });
  if (lastOut === null) result.settleS = 0;
  else if ((lastOut as number) + 1 < seg.rows.length) result.settleS = seg.rows[(lastOut as number) + 1].pc_time - seg.start;
  const sign = target > 0 ? 1 : -1;
  const peak = Math.max(...seg.rows.map((r) => get(r, c) * sign));
  const final = Math.abs(measured) > 1e-9 ? Math.abs(measured) : Math.abs(target);
  result.overshootPct = Math.max(0, (100 * (peak - final)) / final);
  return result;
}

export function wheels(rows: Row[], segs: Segment[]) {
  const steps = segs.map((seg) => [1, 2, 3, 4].map((w) => wheelStep(seg, w)));
  const asymPct = [1, 2, 3, 4].map((w) => {
    const judged = steps.map((s) => s[w - 1]).filter((m): m is WheelStep => !!m && m.judged);
    const pos = judged.filter((m) => m.target > 0).map((m) => m.measured / m.target);
    const neg = judged.filter((m) => m.target < 0).map((m) => m.measured / m.target);
    return pos.length && neg.length ? 100 * ((mean(pos) as number) / (mean(neg) as number) - 1) : null;
  });
  const rest: number[] = [];
  let lastMove: number | null = null;
  for (const r of rows) {
    if ([1, 2, 3, 4].some((w) => Math.abs(get(r, `d_speed_m${w}`)) > 1e-9)) lastMove = r.pc_time;
    else if (lastMove === null || r.pc_time - lastMove > REST_AFTER_MOVE_S) {
      rest.push((mean([1, 2, 3, 4].map((w) => Math.abs(get(r, `pwm_m${w}`)))) as number));
    }
  }
  return { steps, asymPct, pwmRest: mean(rest) };
}

// ---------------------------------------------------------------- level 2

export function body(segs: Segment[]) {
  const inSteps = segs.flatMap((s) => s.rows);
  const vnd = inSteps.map((r) => norm(get(r, "cmd_vx"), get(r, "cmd_vy")));
  const evnOf = (r: Row) => norm(get(r, "vx"), get(r, "vy")) - norm(get(r, "cmd_vx"), get(r, "cmd_vy"));
  const evn = inSteps.map(evnOf);
  const steadyEvn = segs.flatMap((s) => steadyRows(s).map(evnOf));
  const steps = segs.map((seg) => {
    const steady = steadyRows(seg);
    if (!steady.length) return null;
    const [cvx, cvy, cw] = seg.cmd;
    const mvx = mean(steady.map((r) => get(r, "vx"))) as number;
    const mvy = mean(steady.map((r) => get(r, "vy"))) as number;
    const mw = mean(steady.map((r) => get(r, "w"))) as number;
    const step = {
      cmd: seg.cmd,
      meas: [mvx, mvy, mw] as Cmd,
      gainPct: null as number | null,
      dirDeg: null as number | null,
      wGainPct: null as number | null,
    };
    const cmdNorm = norm(cvx, cvy);
    if (cmdNorm > MIN_JUDGED_SPEED) {
      step.gainPct = 100 * (norm(mvx, mvy) / cmdNorm - 1);
      step.dirDeg = deg(wrap(Math.atan2(mvy, mvx) - Math.atan2(cvy, cvx)));
    }
    if (Math.abs(cw) > MIN_JUDGED_W) step.wGainPct = 100 * (mw / cw - 1);
    return step;
  });
  return {
    sigmaVnd: vnd.length > 1 ? pstdev(vnd) : null,
    sigmaEvn: evn.length > 1 ? pstdev(evn) : null,
    evnMax: evn.length ? Math.max(...evn.map(Math.abs)) : null,
    evnMaxSs: steadyEvn.length ? Math.max(...steadyEvn.map(Math.abs)) : null,
    steps,
  };
}

// ---------------------------------------------------------------- IMU (T0 and T3)

function restWindows(rows: Row[]): Row[][] {
  const windows: Row[][] = [];
  let current: Row[] = [];
  let lastMove: number | null = null;
  for (const r of rows) {
    const moving = [1, 2, 3, 4].some((w) => Math.abs(get(r, `d_speed_m${w}`)) > 1e-9) || cmdOf(r).some((v) => v !== 0);
    if (moving) lastMove = r.pc_time;
    if (moving || (lastMove !== null && r.pc_time - lastMove <= REST_AFTER_MOVE_S)) {
      if (current.length > 1) windows.push(current);
      current = [];
    } else {
      current.push(r);
    }
  }
  if (current.length > 1) windows.push(current);
  return windows;
}

export function imu(rows: Row[], segs: Segment[]) {
  const imuRows = rows.filter((r) => get(r, "imu_active"));
  if (!imuRows.length) return null;
  const windows = restWindows(imuRows);
  const rest = windows.flat();
  const span = (w: Row[]) => w[w.length - 1].pc_time - w[0].pc_time;
  const longest = windows.reduce<Row[]>((best, w) => (span(w) > (best.length ? span(best) : -1) ? w : best), []);
  const result = {
    restS: windows.reduce((a, w) => a + span(w), 0),
    biasDps: null as number | null,
    noiseDps: null as number | null,
    driftDpm: null as number | null,
    odomDriftMmMin: null as number | null,
    steps: [] as Array<{
      index: number;
      cmdW: number;
      wWheels: number;
      wGyro: number;
      wheelsVsGyroPct: number | null;
      gyroVsCmdPct: number | null;
      onStand: boolean;
    }>,
  };
  if (rest.length) {
    const gyro = rest.map((r) => deg(get(r, "gyro_w")));
    result.biasDps = mean(gyro);
    result.noiseDps = gyro.length > 1 ? pstdev(gyro) : 0;
  }
  const longSpan = longest.length ? span(longest) : 0;
  if (longSpan >= 5) {
    const a = longest[0];
    const b = longest[longest.length - 1];
    result.driftDpm = (60 * deg(wrap(get(b, "gyro_angle") - get(a, "gyro_angle")))) / longSpan;
    const dPos = norm(get(b, "odometry_x") - get(a, "odometry_x"), get(b, "odometry_y") - get(a, "odometry_y"));
    result.odomDriftMmMin = (60 * 1000 * dPos) / longSpan;
  }
  for (const seg of segs) {
    const steady = steadyRows(seg).filter((r) => get(r, "imu_active"));
    if (!steady.length) continue;
    const wWheels = mean(steady.map((r) => get(r, "w"))) as number;
    const wGyro = mean(steady.map((r) => get(r, "gyro_w"))) as number;
    if (Math.abs(wWheels) < MIN_JUDGED_W && Math.abs(wGyro) < MIN_JUDGED_W) continue;
    const onStand = Math.abs(wGyro) < 0.1 * Math.abs(wWheels);
    result.steps.push({
      index: seg.index,
      cmdW: seg.cmd[2],
      wWheels,
      wGyro,
      wheelsVsGyroPct: !onStand && Math.abs(wGyro) > 1e-6 ? 100 * (wWheels / wGyro - 1) : null,
      gyroVsCmdPct: Math.abs(seg.cmd[2]) > MIN_JUDGED_W ? 100 * (wGyro / seg.cmd[2] - 1) : null,
      onStand,
    });
  }
  return result;
}

// ---------------------------------------------------------------- level 3

/** Where the robot should be at each time: the command (robot frame) integrated from
 * (0, 0, 0) at the start of the first step. Outside the steps the command is zero. */
export function referencePoses(segs: Segment[], times: number[]): Cmd[] {
  const bounds = [...new Set(segs.flatMap((s) => [s.start, s.end]))].sort((a, b) => a - b);
  const cmdAt = (t: number): Cmd => {
    for (const s of segs) if (s.start <= t && t < s.end) return s.cmd;
    return [0, 0, 0];
  };
  const poses: Cmd[] = [];
  let x = 0;
  let y = 0;
  let th = 0;
  let t = segs[0].start;
  for (const target of times) {
    while (t < target - 1e-12) {
      const nextBound = bounds.find((b) => b > t + 1e-12) ?? target;
      const dt = Math.min(INTEGRATION_DT, target - t, nextBound - t);
      const [vx, vy, w] = cmdAt(t + dt / 2);
      const mid = th + (w * dt) / 2;
      x += (vx * Math.cos(mid) - vy * Math.sin(mid)) * dt;
      y += (vx * Math.sin(mid) + vy * Math.cos(mid)) * dt;
      th += w * dt;
      t += dt;
    }
    poses.push([x, y, th]);
  }
  return poses;
}

/** Leva uma pose ao referencial do início: subtrai a origem e gira por −θ₀, para o caminho
 * começar em (0, 0, 0) olhando para +x (docs/metrics.md, seção 6; equivale ao
 * path[0] = 1ª pose da visão do Algoritmo 1 da dissertação). */
function alignToStart(origin: Cmd): (p: Cmd) => Cmd {
  const c = Math.cos(-origin[2]);
  const s = Math.sin(-origin[2]);
  return (p) => {
    const dx = p[0] - origin[0];
    const dy = p[1] - origin[1];
    return [c * dx - s * dy, s * dx + c * dy, wrap(p[2] - origin[2])];
  };
}

const odometryPose = (r: Row): Cmd => [get(r, "odometry_x"), get(r, "odometry_y"), get(r, "odometry_w")];

/** Odometria no início do 1º passo: último pacote até t0 (ou o 1º do passo, se não houver). */
const odometryOrigin = (rows: Row[], segs: Segment[]): Cmd =>
  odometryPose(rows.filter((r) => r.pc_time <= segs[0].start).pop() ?? segs[0].rows[0]);

export function pathMetrics(rows: Row[], segs: Segment[]) {
  if (!rows.some((r) => get(r, "odometry_active"))) return null;
  const t0 = segs[0].start;
  const toStart = alignToStart(odometryOrigin(rows, segs));
  const used = rows.filter((r) => r.pc_time >= t0 && r.pc_time <= segs[segs.length - 1].end);
  if (!used.length) return null;
  const times = used.map((r) => r.pc_time);
  const ref = referencePoses(segs, times);
  const real = used.map((r) => toStart(odometryPose(r)));
  return poseStats(times, ref, real, t0, pathShape(segs, t0));
}

/** Size L (largest side of the box holding the reference path) and length S of the command. */
function pathShape(segs: Segment[], t0: number): { size: number; length: number } {
  const fineTimes: number[] = [];
  for (let i = 0; i <= Math.floor((segs[segs.length - 1].end - t0) / 0.02); i++) fineTimes.push(t0 + i * 0.02);
  const fine = referencePoses(segs, fineTimes);
  const xs = fine.map((p) => p[0]);
  const ys = fine.map((p) => p[1]);
  return {
    size: Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)),
    length: segs.reduce((a, seg) => a + norm(seg.cmd[0], seg.cmd[1]) * duration(seg), 0),
  };
}

/** Level-3 numbers for a real path against a reference path sampled at the same times. */
function poseStats(times: number[], ref: Cmd[], real: Cmd[], t0: number, shape: { size: number; length: number }) {
  const { size, length } = shape;
  const errors = real.map((a, i) => norm(a[0] - ref[i][0], a[1] - ref[i][1]));
  const headings = real.map((a, i) => deg(wrap(a[2] - ref[i][2])));
  const result = {
    sizeM: size,
    lengthM: length,
    rmse: Math.sqrt(mean(errors.map((e) => e * e)) as number),
    max: Math.max(...errors),
    final: errors[errors.length - 1],
    finalReal: real[real.length - 1],
    finalRef: ref[ref.length - 1],
    headingRmsDeg: Math.sqrt(mean(headings.map((h) => h * h)) as number),
    headingMaxDeg: Math.max(...headings.map(Math.abs)),
    devXPct: null as number | null,
    devYPct: null as number | null,
    meanPct: null as number | null,
    perMeterPct: null as number | null,
    series: decimate({ t: times.map((t) => t - t0), ref, real, errors }),
  };
  if (size >= MIN_PATH_SIZE) {
    result.devXPct = (100 * Math.max(...real.map((a, i) => Math.abs(a[0] - ref[i][0])))) / size;
    result.devYPct = (100 * Math.max(...real.map((a, i) => Math.abs(a[1] - ref[i][1])))) / size;
    result.meanPct = (100 * (mean(errors) as number)) / size;
  }
  if (length >= MIN_PATH_SIZE) result.perMeterPct = (100 * errors[errors.length - 1]) / length;
  return result;
}

// ---------------------------------------------------------------- level 3 with vision (ground truth)

const VISION_SPEED_HALF_S = 0.05; // central difference ± this for the vision speed
const LAG_MIN_S = -0.1;
const LAG_MAX_S = 0.4;
const LAG_STEP_S = 0.01;
// Escala odometria × visão: corda de 0,25 s (com 0,05 s o ruído da visão somava vários % na
// distância e dezenas de % na rotação). Só é calculada quando o COMANDO anda/gira o bastante:
// sem isso, a "rotação real" de um quadrado sem giro é só ruído da visão.
const TRAVEL_CHORD_S = 0.25;
const MIN_SCALE_DISTANCE_M = 0.5; // translação comandada mínima para a escala de distância
const MIN_SCALE_ROTATION_RAD = Math.PI; // rotação comandada mínima (meia volta) para a de rotação

/** Vision pose (field frame) at time t, linearly interpolated over the rows that saw the robot. */
function visionTrack(rows: Row[]) {
  const pts = rows.filter((r) => get(r, "vision_valid")).map((r) => ({
    t: r.pc_time, x: get(r, "vision_x"), y: get(r, "vision_y"), w: get(r, "vision_w"),
  }));
  const at = (t: number): Cmd | null => {
    if (!pts.length || t < pts[0].t || t > pts[pts.length - 1].t) return null;
    let lo = 0;
    let hi = pts.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid].t <= t) lo = mid; else hi = mid;
    }
    const a = pts[lo];
    const b = pts[hi];
    if (b.t - a.t > 0.15) return null; // robot unseen for a while
    const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
    return [a.x + k * (b.x - a.x), a.y + k * (b.y - a.y), a.w + k * wrap(b.w - a.w)];
  };
  return { count: pts.length, at };
}

/** Body velocity (robot frame) from the vision by central difference: [vx, vy, w]. */
function visionVelocity(at: (t: number) => Cmd | null, t: number): Cmd | null {
  const a = at(t - VISION_SPEED_HALF_S);
  const b = at(t + VISION_SPEED_HALF_S);
  if (!a || !b) return null;
  const dt = 2 * VISION_SPEED_HALF_S;
  const th = a[2] + wrap(b[2] - a[2]) / 2;
  const gx = (b[0] - a[0]) / dt;
  const gy = (b[1] - a[1]) / dt;
  return [Math.cos(th) * gx + Math.sin(th) * gy, -Math.sin(th) * gx + Math.cos(th) * gy, wrap(b[2] - a[2]) / dt];
}

/** "Motion amount" used to find the vision delay: translation speed plus rotation at the wheel radius. */
const motion = (v: Cmd) => norm(v[0], v[1]) + 0.08 * Math.abs(v[2]);

export function visionMetrics(rows: Row[], segs: Segment[]) {
  const track = visionTrack(rows);
  if (track.count < 10) return null;
  const t0 = segs[0].start;
  const tEnd = segs[segs.length - 1].end;
  const used = rows.filter((r) => r.pc_time >= t0 && r.pc_time <= tEnd);
  if (!used.length) return null;

  // vision delay relative to the feedback: shift that best matches the wheels' motion profile
  let lag = 0;
  const moving = used.filter((r) => motion([get(r, "vx"), get(r, "vy"), get(r, "w")]) > 0.05);
  if (moving.length >= 20) {
    let best = Infinity;
    for (let d = LAG_MIN_S; d <= LAG_MAX_S + 1e-9; d += LAG_STEP_S) {
      let sum = 0;
      let n = 0;
      for (const r of used) {
        const v = visionVelocity(track.at, r.pc_time + d);
        if (!v) continue;
        sum += (motion([get(r, "vx"), get(r, "vy"), get(r, "w")]) - motion(v)) ** 2;
        n++;
      }
      if (n >= used.length / 2 && sum / n < best) {
        best = sum / n;
        lag = d;
      }
    }
  }
  const at = (t: number) => track.at(t + lag);

  // Alinha no início: pose da visão em t0 → (0, 0, 0). Algumas gravações só têm visão até
  // ~0,25 s depois do 1º passo; aí a origem é a 1ª pose da visão em até 0,5 s. Nesse tempo o
  // robô ainda está acelerando e a visão está atrasada, então ele quase não andou.
  // originDelayMs diz quanto a origem ficou depois de t0 (0 = alinhado em t0).
  let origin = at(t0);
  let originT = t0;
  for (const r of used) {
    if (origin || r.pc_time > t0 + 0.5) break;
    origin = at(r.pc_time);
    originT = r.pc_time;
  }
  if (!origin) return null;
  const toStart = alignToStart(origin);
  const seen = used.map((r) => ({ r, v: at(r.pc_time) })).filter((x): x is { r: Row; v: Cmd } => !!x.v);
  if (seen.length < 10) return null;
  const times = seen.map((x) => x.r.pc_time);
  const vision = seen.map((x) => toStart(x.v));
  const ref = referencePoses(segs, times);
  const shape = pathShape(segs, t0);
  const cmdRotation = segs.reduce((a, seg) => a + Math.abs(seg.cmd[2]) * duration(seg), 0); // rad comandados

  // odometry aligned the same way, at the same times
  const odomToStart = alignToStart(odometryOrigin(rows, segs));
  const odometryOn = rows.some((r) => get(r, "odometry_active"));
  const odom = seen.map(({ r }) => odomToStart(odometryPose(r)));

  // Distância e rotação percorridas, somando cordas de TRAVEL_CHORD_S segundos. A corda é por
  // tempo (antes eram 5 amostras: 0,5 s a 10 Hz e 50 ms a 100 Hz), para a escala não mudar com a
  // taxa de feedback.
  const travelled = (p: Cmd[]) => {
    let d = 0;
    let rot = 0;
    let last = 0;
    for (let i = 1; i < p.length; i++) {
      if (times[i] - times[last] < TRAVEL_CHORD_S && i < p.length - 1) continue;
      d += norm(p[i][0] - p[last][0], p[i][1] - p[last][1]);
      rot += Math.abs(wrap(p[i][2] - p[last][2]));
      last = i;
    }
    return { d, rot };
  };
  const tv = travelled(vision);
  const to = travelled(odom);

  // per step, steady state: real body velocity (vision) × wheels × command
  const steps = segs.filter((seg) => isMoving(seg.cmd)).map((seg) => {
    const steady = steadyRows(seg);
    if (steady.length < 2) return null;
    const a = at(steady[0].pc_time);
    const b = at(steady[steady.length - 1].pc_time);
    if (!a || !b) return null;
    const dt = steady[steady.length - 1].pc_time - steady[0].pc_time;
    const th = a[2] + wrap(b[2] - a[2]) / 2;
    const gx = (b[0] - a[0]) / dt;
    const gy = (b[1] - a[1]) / dt;
    const real: Cmd = [Math.cos(th) * gx + Math.sin(th) * gy, -Math.sin(th) * gx + Math.cos(th) * gy, wrap(b[2] - a[2]) / dt];
    const wheelsV: Cmd = [
      mean(steady.map((r) => get(r, "vx"))) as number,
      mean(steady.map((r) => get(r, "vy"))) as number,
      mean(steady.map((r) => get(r, "w"))) as number,
    ];
    const cmdNorm = norm(seg.cmd[0], seg.cmd[1]);
    const translating = cmdNorm > MIN_JUDGED_SPEED;
    const rotating = Math.abs(seg.cmd[2]) > MIN_JUDGED_W;
    return {
      index: seg.index,
      cmd: seg.cmd,
      real,
      wheels: wheelsV,
      // real speed vs command, and vs what the wheels report (negative = slip/loss)
      realVsCmdPct: translating ? 100 * (norm(real[0], real[1]) / cmdNorm - 1) : rotating ? 100 * (real[2] / seg.cmd[2] - 1) : null,
      realVsWheelsPct: translating && norm(wheelsV[0], wheelsV[1]) > 1e-6
        ? 100 * (norm(real[0], real[1]) / norm(wheelsV[0], wheelsV[1]) - 1)
        : rotating && Math.abs(wheelsV[2]) > 1e-6 ? 100 * (real[2] / wheelsV[2] - 1) : null,
      dirDeg: translating ? deg(wrap(Math.atan2(real[1], real[0]) - Math.atan2(seg.cmd[1], seg.cmd[0]))) : null,
      yawDps: translating ? deg(real[2]) : null, // rotation while only translating
    };
  });

  // level 2 with the real speed (paper Table 4)
  const evn = used
    .map((r) => {
      const v = visionVelocity(at, r.pc_time);
      return v ? norm(v[0], v[1]) - norm(get(r, "cmd_vx"), get(r, "cmd_vy")) : null;
    })
    .filter((e): e is number => e !== null);
  // A diferença central não pode entrar no próximo passo. at() já desloca a visão pelo lag
  // (fica no tempo do feedback), então basta a meia janela; descontar o lag de novo jogava fora
  // ~lag segundos bons do fim de cada passo.
  const steadyEvn = segs.flatMap((seg) => steadyRows(seg).filter((r) => r.pc_time <= seg.end - VISION_SPEED_HALF_S).map((r) => {
    const v = visionVelocity(at, r.pc_time);
    return v ? norm(v[0], v[1]) - norm(get(r, "cmd_vx"), get(r, "cmd_vy")) : null;
  })).filter((e): e is number => e !== null);

  const odomErr = odometryOn ? odom.map((o, i) => norm(o[0] - vision[i][0], o[1] - vision[i][1])) : [];
  const odomHead = odometryOn ? odom.map((o, i) => deg(wrap(o[2] - vision[i][2]))) : [];
  return {
    lagMs: lag * 1000,
    originDelayMs: (originT - t0) * 1000,
    coveragePct: (100 * seen.length) / used.length,
    samples: track.count,
    commandVsVision: poseStats(times, ref, vision, t0, shape),
    odometryVsVision: odometryOn
      ? {
        rmse: Math.sqrt(mean(odomErr.map((e) => e * e)) as number),
        max: Math.max(...odomErr),
        final: odomErr[odomErr.length - 1],
        headingRmsDeg: Math.sqrt(mean(odomHead.map((h) => h * h)) as number),
        // Tabela 10 da dissertação: erro máximo de distância (max) e de ângulo (este) odometria × visão
        headingMaxDeg: Math.max(...odomHead.map(Math.abs)),
        headingFinalDeg: odomHead[odomHead.length - 1],
        // odometry distance / real distance - 1: scale error to calibrate
        distanceScalePct: shape.length >= MIN_SCALE_DISTANCE_M && tv.d > MIN_PATH_SIZE ? 100 * (to.d / tv.d - 1) : null,
        rotationScalePct: cmdRotation >= MIN_SCALE_ROTATION_RAD && tv.rot > 0.5 ? 100 * (to.rot / tv.rot - 1) : null,
        travelledM: tv.d,
        rotatedDeg: deg(tv.rot),
      }
      : null,
    sigmaEvn: evn.length > 1 ? pstdev(evn) : null,
    evnMax: evn.length ? Math.max(...evn.map(Math.abs)) : null,
    evnMaxSs: steadyEvn.length ? Math.max(...steadyEvn.map(Math.abs)) : null,
    steps: steps.filter((x) => x !== null),
    series: decimate({ t: times.map((t) => t - t0), vision, odometry: odom }),
  };
}

function decimate<T extends Record<string, unknown[]>>(series: T, maxPoints = 1500): T {
  const n = (Object.values(series)[0] ?? []).length;
  const step = Math.max(1, Math.ceil(n / maxPoints));
  if (step === 1) return series;
  const out = {} as Record<string, unknown[]>;
  for (const [k, v] of Object.entries(series)) out[k] = v.filter((_, i) => i % step === 0 || i === n - 1);
  return out as T;
}

// ---------------------------------------------------------------- everything

/** Time series for the report charts, decimated to at most maxPoints. */
function chartSeries(rows: Row[], t0: number, maxPoints = 1500) {
  const step = Math.max(1, Math.ceil(rows.length / maxPoints));
  const picked = rows.filter((_, i) => i % step === 0);
  const col = (k: string) => picked.map((r) => get(r, k));
  return {
    t: picked.map((r) => r.pc_time - t0),
    cmd: { vx: col("cmd_vx"), vy: col("cmd_vy"), w: col("cmd_w") },
    target: { vx: col("target_vx"), vy: col("target_vy"), w: col("target_w") },
    measured: { vx: col("vx"), vy: col("vy"), w: col("w") },
    gyroW: col("gyro_w"),
    desired: [1, 2, 3, 4].map((w) => col(`d_speed_m${w}`)),
    speed: [1, 2, 3, 4].map((w) => col(`c_speed_m${w}`)),
    pwm: [1, 2, 3, 4].map((w) => col(`pwm_m${w}`)),
  };
}

export function analyze(rows: Row[]) {
  const q = quality(rows);
  const { segs, exact } = segments(rows);
  if (!segs.length || !rows.length) {
    return { quality: q, exactSteps: exact, segments: [], wheels: null, body: null, imu: null, path: null, vision: null, charts: null };
  }
  const t0 = segs[0].start;
  return {
    quality: q,
    exactSteps: exact,
    segments: segs.map((s) => ({ index: s.index, start: s.start - t0, end: s.end - t0, cmd: s.cmd, moving: isMoving(s.cmd) })),
    wheels: wheels(rows, segs),
    body: body(segs),
    imu: imu(rows, segs),
    path: pathMetrics(rows, segs),
    vision: visionMetrics(rows, segs),
    charts: chartSeries(rows, t0),
  };
}

export type Analysis = ReturnType<typeof analyze>;
