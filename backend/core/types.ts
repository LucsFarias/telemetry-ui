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
  // Odometry/calibration fields (ssl-embedded feat/kinematics-odometry-calibration).
  // Older firmware leaves them at protobuf defaults (0 / false).
  robotTimeUs: number; // robot clock, µs since boot (wraps ~71 min)
  target: { vx: number; vy: number; w: number }; // body speed after the accel limits
  odometry: { x: number; y: number; w: number; active: boolean }; // on-robot pose (m, m, rad)
  imu: { w: number; angle: number; active: boolean }; // gyro z rad/s, integrated heading rad
  encoderTicks: MotorGroup; // X4 counts since boot (wrap as int32: use differences)
  feedbackPeriodMs: number; // feedback period in use (0 = old firmware)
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
  // IP that sent the last feedback (the Raspberry bridge). Raspberries are
  // swapped between robots, so this mapping is learned live, never configured.
  source?: string;
}
