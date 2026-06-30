/**
 * alerts.ts
 * Evaluates a RobotSnapshot against the configured thresholds and produces a
 * list of Alert. Mirrors telemetry_monitor/telemetry/alert_engine.py.
 */

import { THRESHOLDS } from "./config";
import type { Alert, RobotSnapshot } from "./types";

type Thresholds = typeof THRESHOLDS;

// signed, 2-decimal format -> matches Python's f"{value:+.2f}"
const signed = (n: number): string => `${n >= 0 ? "+" : ""}${n.toFixed(2)}`;

export function evaluateAlerts(s: RobotSnapshot, t: Thresholds = THRESHOLDS): Alert[] {
  const alerts: Alert[] = [];

  // battery
  if (s.battery <= t.batteryCritical) {
    alerts.push({ level: "critical", message: `BATERIA CRÍTICA: ${s.battery.toFixed(2)}V` });
  } else if (s.battery <= t.batteryWarn) {
    alerts.push({ level: "warn", message: `Bateria baixa: ${s.battery.toFixed(2)}V` });
  }

  // motor currents
  [s.current.m1, s.current.m2, s.current.m3, s.current.m4].forEach((c, i) => {
    const ac = Math.abs(c);
    if (ac >= t.currentCritical) {
      alerts.push({ level: "critical", message: `CORRENTE CRÍTICA M${i + 1}: ${signed(c)}A` });
    } else if (ac >= t.currentWarn) {
      alerts.push({ level: "warn", message: `Corrente elevada M${i + 1}: ${signed(c)}A` });
    }
  });

  // motor velocities
  [s.velocity.m1, s.velocity.m2, s.velocity.m3, s.velocity.m4].forEach((v, i) => {
    const av = Math.abs(v);
    if (av >= t.velocityCritical) {
      alerts.push({ level: "critical", message: `VELOCIDADE CRÍTICA M${i + 1}: ${signed(v)}` });
    } else if (av >= t.velocityWarn) {
      alerts.push({ level: "warn", message: `Velocidade elevada M${i + 1}: ${signed(v)}` });
    }
  });

  // kick load
  if (s.kickLoad >= t.kickloadWarn) {
    alerts.push({ level: "warn", message: `Carga de chute alta: ${s.kickLoad.toFixed(0)}%` });
  }

  return alerts;
}
