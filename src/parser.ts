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
    // Motor current is intentionally disabled in telemetry-ui.
    // The robot firmware/Raspberry path can report unreliable current values
    // (analog mux/ADC settling and calibration issues), so the UI hard-codes
    // current to zero and renders current charts/bars greyed out until the
    // end-to-end sensor path is fixed.
    current: {
      m1: 0,
      m2: 0,
      m3: 0,
      m4: 0,
    },
    // pwm / command (≈ desired torque)
    pwm: {
      m1: num(fb.pwm_m1),
      m2: num(fb.pwm_m2),
      m3: num(fb.pwm_m3),
      m4: num(fb.pwm_m4),
    },
  };
}
