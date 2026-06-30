/**
 * types.ts
 * Domain models, decoupled from protobuf — the rest of the app only knows these.
 * Mirrors telemetry_monitor/telemetry/models.py (RobotSnapshot, MotorGroup).
 */

export interface MotorGroup {
  m1: number;
  m2: number;
  m3: number;
  m4: number;
}

export interface RobotSnapshot {
  robotId: number;
  battery: number;
  kickLoad: number;
  irBall: boolean;
  vx: number;
  vy: number;
  w: number;
  velocity: MotorGroup;
  current: MotorGroup;
}

export type AlertLevel = "warn" | "critical";

export interface Alert {
  level: AlertLevel;
  message: string;
}

/** Evolving state of one robot: latest snapshot + active alerts + freshness. */
export interface RobotState {
  snapshot: RobotSnapshot;
  alerts: Alert[];
  lastSeen: number; // performance.now() ms when last packet arrived
}
