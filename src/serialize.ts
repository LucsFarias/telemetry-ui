/**
 * serialize.ts
 * Converts the internal RobotView / config into the plain JSON shapes sent to
 * the browser. velocity/current become [m1..m4] arrays — convenient for bars.
 */

import { MULTICAST_GROUP, RECEIVE_PORT, STALE_MS } from "./config";
import { getSettings } from "./settings";
import type { Summary } from "./collector";
import type { Alert } from "./types";
import type { RobotView } from "./registry";

export interface RobotJson {
  id: number;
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
  alerts: Alert[];
}

export interface StateJson {
  ts: number;
  summary: Summary;
  robots: RobotJson[];
}

const r3 = (n: number): number => Math.round(n * 1000) / 1000;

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
    alerts: v.alerts,
  };
}

export function serializeState(views: RobotView[], summary: Summary): StateJson {
  return {
    ts: Date.now(),
    summary,
    robots: views.map(serializeRobot),
  };
}

export function serializeConfig() {
  const s = getSettings();
  return {
    thresholds: s.thresholds,
    scales: s.scales,
    maxRobots: s.maxRobots,
    names: s.names,
    staleMs: STALE_MS,
    multicast: { group: MULTICAST_GROUP, port: RECEIVE_PORT },
  };
}
