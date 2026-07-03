/**
 * parser.ts
 * Converts a raw protobuf `Feedback` payload into a RobotSnapshot.
 * Mirrors telemetry_monitor/telemetry/parser.py — the standard wire format is a
 * RAW Feedback message (not wrapped).
 */

import type protobuf from "protobufjs";
import type { RobotSnapshot } from "./types";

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

  return {
    robotId: num(fb.id),
    feedbackCount: num(fb.feedback_count),
    battery: num(fb.batteryCharge),
    kickLoad: num(fb.capacitorCharge),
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
    // firmware-computed instantaneous stall-risk bits (0/1).
    // Older logs do not have these fields; alerts can still derive the same
    // condition from desiredSpeed/speed/pwm for replay simulations.
    stallRisk: {
      m1: num(fb.stall_risk_m1),
      m2: num(fb.stall_risk_m2),
      m3: num(fb.stall_risk_m3),
      m4: num(fb.stall_risk_m4),
    },
    stallRiskThresholds: {
      desiredMin: num(fb.stall_risk_desired_min),
      speedMax: num(fb.stall_risk_speed_max),
      pwmMin: num(fb.stall_risk_pwm_min),
    },
  };
}
