/**
 * parser.ts
 * Converts a raw protobuf `Feedback` payload into a RobotSnapshot.
 * Mirrors telemetry_monitor/telemetry/parser.py — the standard wire format is a
 * RAW Feedback message (not wrapped).
 */

import type protobuf from "protobufjs";
import type { RobotSnapshot } from "../state/types";

export function parseFeedback(
  FeedbackType: protobuf.Type,
  data: Buffer,
): RobotSnapshot {
  const message = FeedbackType.decode(data);
  const fb = FeedbackType.toObject(message, { defaults: true }) as Record<
    string,
    number | boolean
  >;

  const num = (v: number | boolean | undefined) => Number(v ?? 0);
  const capacitorPercent = (v: number) => (v <= 1.5 ? v * 100 : v);

  return {
    robotId: num(fb.id),
    feedbackCount: num(fb.feedback_count),
    battery: num(fb.batteryCharge),
    kickLoad: capacitorPercent(num(fb.capacitorCharge)),
    irBall: Boolean(fb.hasBall),
    vx: num(fb.vx),
    vy: num(fb.vy),
    w: num(fb.w),
    // measured motor speed (rad/s)
    speed: {
      m1: num(fb.c_speed_m1),
      m2: num(fb.c_speed_m2),
      m3: num(fb.c_speed_m3),
      m4: num(fb.c_speed_m4),
    },
    // commanded motor speed (rad/s)
    desiredSpeed: {
      m1: num(fb.d_speed_m1),
      m2: num(fb.d_speed_m2),
      m3: num(fb.d_speed_m3),
      m4: num(fb.d_speed_m4),
    },
    // speed error (rad/s)
    error: {
      m1: num(fb.error_m1),
      m2: num(fb.error_m2),
      m3: num(fb.error_m3),
      m4: num(fb.error_m4),
    },
    // motor current (A)
    current: {
      m1: num(fb.current_m1),
      m2: num(fb.current_m2),
      m3: num(fb.current_m3),
      m4: num(fb.current_m4),
    },
    // pwm / command (≈ desired torque)
    pwm: {
      m1: num(fb.pwm_m1),
      m2: num(fb.pwm_m2),
      m3: num(fb.pwm_m3),
      m4: num(fb.pwm_m4),
    },
    robotTimeUs: num(fb.robot_time_us),
    target: {
      vx: num(fb.target_vx),
      vy: num(fb.target_vy),
      w: num(fb.target_w),
    },
    odometry: {
      x: num(fb.odometry_x),
      y: num(fb.odometry_y),
      w: num(fb.odometry_w),
      active: Boolean(fb.odometry_active),
    },
    imu: {
      w: num(fb.gyro_w),
      angle: num(fb.gyro_angle),
      active: Boolean(fb.imu_active),
    },
    encoderTicks: {
      m1: num(fb.encoder_ticks_m1),
      m2: num(fb.encoder_ticks_m2),
      m3: num(fb.encoder_ticks_m3),
      m4: num(fb.encoder_ticks_m4),
    },
    feedbackPeriodMs: num(fb.feedback_period_ms),
  };
}
