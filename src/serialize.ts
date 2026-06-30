/**
 * serialize.ts
 * Converts the internal RobotView / config into the plain JSON shapes sent to
 * the browser. velocity/current become [m1..m4] arrays — convenient for bars.
 */

import {
  MAX_ROBOTS,
  MULTICAST_GROUP,
  RECEIVE_PORT,
  SCALES,
  STALE_MS,
  THRESHOLDS,
} from "./config";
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
  speed: [number, number, number, number]; // rad/s
  current: [number, number, number, number]; // A
  alerts: Alert[];
}

export interface StateJson {
  ts: number;
  summary: Summary;
  robots: RobotJson[];
}

const r3 = (n: number): number => Math.round(n * 1000) / 1000;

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
    speed: [r3(s.speed.m1), r3(s.speed.m2), r3(s.speed.m3), r3(s.speed.m4)],
    current: [r3(s.current.m1), r3(s.current.m2), r3(s.current.m3), r3(s.current.m4)],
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
  return {
    thresholds: THRESHOLDS,
    scales: SCALES,
    staleMs: STALE_MS,
    maxRobots: MAX_ROBOTS,
    multicast: { group: MULTICAST_GROUP, port: RECEIVE_PORT },
  };
}
