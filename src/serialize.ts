/**
 * serialize.ts
 * Converts the internal RobotView / config into the plain JSON shapes sent to
 * the browser. velocity/current become [m1..m4] arrays — convenient for bars.
 */

import { STALE_MS } from "./config";
import { getSettings } from "./settings";
import { listNetworkInterfaces } from "./receiver";
import type { Summary } from "./collector";
import type { Alert } from "./types";
import type { RobotView } from "./registry";
import type { FieldSnapshot } from "./field";
import type { GcSnapshot } from "./gc";
import type { RecorderStatus } from "./recorder";
import type { ReplayStatus } from "./replay";

export interface RobotJson {
  id: number;
  feedbackCount: number;
  online: boolean;
  ageMs: number;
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
  stallRisk: [number, number, number, number]; // 0/1 high-PWM + low-speed risk
  stallRiskThresholds: {
    desiredMin: number;
    speedMax: number;
    pwmMin: number;
  };
  alerts: Alert[];
}

export interface StateJson {
  ts: number;
  summary: Summary;
  robots: RobotJson[];
  field: FieldSnapshot;
  gameController: GcSnapshot;
  gameOn: boolean;
  recording: {
    active: boolean;
    id: string | null;
    name: string;
    durationMs: number;
    bytes: number;
  };
  replay: ReplayStatus | null;
}

const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const r0 = (n: number): number => Math.round(n);

const mg = (g: { m1: number; m2: number; m3: number; m4: number }): [number, number, number, number] => [
  r3(g.m1),
  r3(g.m2),
  r3(g.m3),
  r3(g.m4),
];

export function serializeRobot(v: RobotView): RobotJson {
  const s = v.snapshot;
  return {
    id: s.robotId,
    feedbackCount: s.feedbackCount,
    online: v.online,
    ageMs: Math.round(v.ageMs),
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
    stallRisk: mg(s.stallRisk),
    stallRiskThresholds: {
      desiredMin: r3(s.stallRiskThresholds.desiredMin),
      speedMax: r3(s.stallRiskThresholds.speedMax),
      pwmMin: r3(s.stallRiskThresholds.pwmMin),
    },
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
): StateJson {
  return {
    ts: Date.now(),
    summary,
    robots: views.map(serializeRobot),
    field: serializeField(field),
    gameController: gc,
    gameOn: getSettings().gameOn,
    recording: {
      active: rec.recording,
      id: rec.id,
      name: rec.name,
      durationMs: rec.durationMs,
      bytes: rec.bytes,
    },
    replay,
  };
}

/** Rounds field coordinates to whole mm to keep the SSE payload small. */
function serializeField(f: FieldSnapshot): FieldSnapshot {
  return {
    online: f.online,
    ageMs: f.ageMs,
    geometry: f.geometry,
    robots: f.robots.map((r) => ({ ...r, x: r0(r.x), y: r0(r.y), orientation: r3(r.orientation) })),
    ball: f.ball ? { x: r0(f.ball.x), y: r0(f.ball.y) } : null,
  };
}

export function serializeConfig() {
  const s = getSettings();
  return {
    thresholds: s.thresholds,
    scales: s.scales,
    maxRobots: s.maxRobots,
    names: s.names,
    team: s.team,
    gameOn: s.gameOn,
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
