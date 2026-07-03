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

export interface StallRiskThresholds {
  desiredMin: number;
  speedMax: number;
  pwmMin: number;
}

export interface RobotSnapshot {
  robotId: number;
  feedbackCount: number;
  battery: number; // V
  kickLoad: number; // % (capacitor charge)
  irBall: boolean;
  vx: number; // m/s
  vy: number; // m/s
  w: number; // rad/s
  speed: MotorGroup; // measured motor speed, rad/s
  desiredSpeed: MotorGroup; // commanded motor speed, rad/s
  error: MotorGroup; // speed error, rad/s
  current: MotorGroup; // motor current, A
  pwm: MotorGroup; // pwm / command (≈ desired torque)
  stallRisk: MotorGroup; // 0/1 instantaneous high-PWM + low-speed risk flag
  stallRiskThresholds: StallRiskThresholds; // thresholds used by firmware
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
