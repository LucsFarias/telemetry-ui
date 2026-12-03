/**
 * serialize.ts
 * Converts the internal RobotView / config into the plain JSON shapes sent to
 * the browser. velocity/current become [m1..m4] arrays — convenient for bars.
 */

import { APP_VERSION, STALE_MS } from "../config/constants";
import { getSettings, updateSettings, type TeamColor } from "../config/settings";
import { listNetworkInterfaces } from "../connection/receiver";
import type { Summary } from "../collector";
import type { Alert } from "../core/types";
import type { RobotSample, RobotView } from "../core/registry";
import type { CommandView } from "../core/commandLog";
import type { FieldSnapshot } from "../core/field";
import type { GcSnapshot } from "../core/gc";
import type { RecorderStatus } from "../logs/recorder";
import type { ReplayStatus } from "../logs/replay";
import { RUNTIME_MODE, type RuntimeMode } from "../config/runtime";

export interface RobotJson {
  id: number;
  feedbackCount: number;
  online: boolean;
  ageMs: number;
  ip: string | null; // sender of the last feedback (Raspberry bridge)
  battery: number;
  kickLoad: number;
  irBall: boolean;
  vx: number;
  vy: number;
  w: number;
  speed: [number, number, number, number]; // rad/s (measured)
  desiredSpeed: [number, number, number, number]; // rad/s (commanded)
  error: [number, number, number, number]; // rad/s (speed error)
  current: [number, number, number, number]; // A
  pwm: [number, number, number, number]; // pwm / command
  robotTimeUs: number;
  target: { vx: number; vy: number; w: number }; // body speed after accel limits
  odometry: { x: number; y: number; w: number; active: boolean };
  imu: { w: number; angle: number; active: boolean };
  encoderTicks: [number, number, number, number];
  feedbackPeriodMs: number;
  /** PC command in effect (local, other PC or replayed); null when none in the last 500 ms. */
  command: CommandJson | null;
  alerts: Alert[];
}

export type CommandJson = CommandView;

/** One feedback packet for chart history: robot fields + the command in effect. */
export type SampleJson = Omit<RobotJson, "online" | "ageMs" | "ip" | "alerts"> & {
  seq: number;
  /** epoch ms live, ms into the recording in replay */
  t: number;
};

export interface StateJson {
  ts: number;
  summary: Summary;
  robots: RobotJson[];
  field: FieldSnapshot;
  gameController: GcSnapshot;
  team: TeamColor;
  teamMode: "auto" | "manual";
  detectedTeam: TeamColor | null;
  gameOn: boolean;
  runtimeMode: RuntimeMode;
  recording: {
    active: boolean;
    id: string | null;
    name: string;
    durationMs: number;
    bytes: number;
  };
  replay: ReplayStatus | null;
  /**
   * Every feedback packet since this client's previous frame (SSE only). The
   * robots[] above is just the latest state; charts build history from this.
   */
  samples?: SampleJson[];
}

const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const r0 = (n: number): number => Math.round(n);

function normalizeTeamName(name: string | undefined): string {
  return (name ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function detectRobocinTeam(gc: GcSnapshot): TeamColor | null {
  const blue = normalizeTeamName(gc.blue?.name);
  const yellow = normalizeTeamName(gc.yellow?.name);
  if (blue.includes("robocin")) return "blue";
  if (yellow.includes("robocin")) return "yellow";
  return null;
}

const mg = (g: { m1: number; m2: number; m3: number; m4: number }): [number, number, number, number] => [
  r3(g.m1),
  r3(g.m2),
  r3(g.m3),
  r3(g.m4),
];

function serializeCommand(c: CommandView | null | undefined): CommandJson | null {
  if (!c) return null;
  return { ...c, vx: r3(c.vx), vy: r3(c.vy), w: r3(c.w), kickStrength: r3(c.kickStrength), dribblerSpeed: r3(c.dribblerSpeed) };
}

function snapshotFields(s: RobotView["snapshot"]) {
  return {
    id: s.robotId,
    feedbackCount: s.feedbackCount,
    battery: r3(s.battery),
    kickLoad: r3(s.kickLoad),
    irBall: s.irBall,
    vx: r3(s.vx),
    vy: r3(s.vy),
    w: r3(s.w),
    speed: mg(s.speed),
    desiredSpeed: mg(s.desiredSpeed),
    error: mg(s.error),
    current: mg(s.current),
    pwm: mg(s.pwm),
    robotTimeUs: s.robotTimeUs,
    target: { vx: r3(s.target.vx), vy: r3(s.target.vy), w: r3(s.target.w) },
    odometry: { x: r3(s.odometry.x), y: r3(s.odometry.y), w: r3(s.odometry.w), active: s.odometry.active },
    imu: { w: r3(s.imu.w), angle: r3(s.imu.angle), active: s.imu.active },
    // integer counts, no rounding
    encoderTicks: [s.encoderTicks.m1, s.encoderTicks.m2, s.encoderTicks.m3, s.encoderTicks.m4] as [number, number, number, number],
    feedbackPeriodMs: s.feedbackPeriodMs,
  };
}

export function serializeSample(sample: RobotSample): SampleJson {
  return {
    seq: sample.seq,
    t: sample.t,
    ...snapshotFields(sample.snapshot),
    command: serializeCommand(sample.command),
  };
}

export function serializeRobot(v: RobotView): RobotJson {
  return {
    ...snapshotFields(v.snapshot),
    online: v.online,
    ageMs: Math.round(v.ageMs),
    ip: v.source ?? null,
    command: serializeCommand(v.command),
    alerts: v.alerts,
  };
}

export function serializeState(
  views: RobotView[],
  summary: Summary,
  field: FieldSnapshot,
  gc: GcSnapshot,
  rec: RecorderStatus,
  replay: ReplayStatus | null,
  samples?: RobotSample[],
): StateJson {
  const settings = getSettings();
  const detectedTeam = detectRobocinTeam(gc);
  if (detectedTeam && detectedTeam !== settings.team) {
    updateSettings({ team: detectedTeam, teamMode: "auto" });
  }
  const current = detectedTeam ?? getSettings().team;
  return {
    ts: Date.now(),
    summary,
    robots: views.map(serializeRobot),
    field: serializeField(field),
    gameController: gc,
    team: current,
    teamMode: detectedTeam ? "auto" : getSettings().teamMode,
    detectedTeam,
    gameOn: getSettings().gameOn,
    runtimeMode: RUNTIME_MODE,
    recording: {
      active: rec.recording,
      id: rec.id,
      name: rec.name,
      durationMs: rec.durationMs,
      bytes: rec.bytes,
    },
    replay,
    ...(samples ? { samples: samples.map(serializeSample) } : {}),
  };
}

/** Rounds field coordinates to whole mm to keep the SSE payload small. */
function serializeField(f: FieldSnapshot): FieldSnapshot {
  return {
    online: f.online,
    ageMs: f.ageMs,
    geometry: f.geometry,
    robots: f.robots.map((r) => ({ ...r, x: r0(r.x), y: r0(r.y), orientation: r3(r.orientation), vx: r0(r.vx), vy: r0(r.vy), ax: r0(r.ax), ay: r0(r.ay) })),
    ball: f.ball ? { x: r0(f.ball.x), y: r0(f.ball.y) } : null,
  };
}

export function serializeConfig() {
  const s = getSettings();
  return {
    appVersion: APP_VERSION,
    thresholds: s.thresholds,
    scales: s.scales,
    maxRobots: s.maxRobots,
    names: s.names,
    team: s.team,
    teamMode: s.teamMode,
    gameOn: s.gameOn,
    runtimeMode: RUNTIME_MODE,
    replayBroadcast: s.replayBroadcast,
    staleMs: STALE_MS,
    network: s.network,
    localInterfaces: listNetworkInterfaces(),
    // legacy aliases (kept so older UI builds don't crash)
    multicast: s.network.telemetry,
    vision: s.network.vision,
    control: s.network.control,
  };
}
