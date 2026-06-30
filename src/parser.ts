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
    velocity: {
      m1: num(fb.d_speed_m1),
      m2: num(fb.d_speed_m2),
      m3: num(fb.d_speed_m3),
      m4: num(fb.d_speed_m4),
    },
    current: {
      m1: num(fb.c_speed_m1),
      m2: num(fb.c_speed_m2),
      m3: num(fb.c_speed_m3),
      m4: num(fb.c_speed_m4),
    },
  };
}
