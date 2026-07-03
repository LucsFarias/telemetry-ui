/**
 * alerts.ts
 * Evaluates a RobotSnapshot against the configured thresholds and produces a
 * list of Alert. Mirrors telemetry_monitor/telemetry/alert_engine.py.
 */

import { getSettings, type Thresholds } from "./settings";
import type { Alert, RobotSnapshot } from "./types";

export function evaluateAlerts(s: RobotSnapshot, t: Thresholds = getSettings().thresholds): Alert[] {
  const alerts: Alert[] = [];

  // battery — lower is worse
  if (s.battery <= t.batteryCritical) {
    alerts.push({ level: "critical", message: `BATERIA CRÍTICA: ${s.battery.toFixed(2)}V` });
  } else if (s.battery <= t.batteryWarn) {
    alerts.push({ level: "warn", message: `Bateria baixa: ${s.battery.toFixed(2)}V` });
  }

  // Current values are kept as grounding data for charts/replay, but current
  // alerts stay disabled until the sensor path is calibrated end-to-end.

  // motor stall risk — telemetry-only signal, useful in live view and replay.
  // Replay can tune these thresholds via Settings because the grounding values
  // (desired speed, measured speed, PWM, current, and firmware thresholds) are
  // all recorded in the protobuf feedback packet.
  const desired = [s.desiredSpeed.m1, s.desiredSpeed.m2, s.desiredSpeed.m3, s.desiredSpeed.m4];
  const measured = [s.speed.m1, s.speed.m2, s.speed.m3, s.speed.m4];
  const pwm = [s.pwm.m1, s.pwm.m2, s.pwm.m3, s.pwm.m4];
  const firmwareStallRisk = [s.stallRisk.m1, s.stallRisk.m2, s.stallRisk.m3, s.stallRisk.m4];
  for (let idx = 0; idx < 4; idx++) {
    const derivedStallRisk =
      Math.abs(desired[idx]) >= t.stallDesiredMin &&
      Math.abs(measured[idx]) <= t.stallSpeedMax &&
      Math.abs(pwm[idx]) >= t.stallPwmMin;
    if (firmwareStallRisk[idx] || derivedStallRisk) {
      alerts.push({
        level: "warn",
        message:
          `Risco de stall M${idx + 1}: ` +
          `des=${desired[idx].toFixed(1)}rad/s ` +
          `med=${measured[idx].toFixed(1)}rad/s ` +
          `pwm=${pwm[idx].toFixed(1)}`,
      });
    }
  }

  // capacitor / kick charge (%) — higher is worse
  if (s.kickLoad >= t.capacityCritical) {
    alerts.push({ level: "critical", message: `CAPACITOR CRÍTICO: ${s.kickLoad.toFixed(0)}%` });
  } else if (s.kickLoad >= t.capacityWarn) {
    alerts.push({ level: "warn", message: `Capacitor carregado: ${s.kickLoad.toFixed(0)}%` });
  }

  return alerts;
}
