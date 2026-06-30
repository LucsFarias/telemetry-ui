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

  // battery — lower is worse
  if (s.battery <= t.batteryCritical) {
    alerts.push({ level: "critical", message: `BATERIA CRÍTICA: ${s.battery.toFixed(2)}V` });
  } else if (s.battery <= t.batteryWarn) {
    alerts.push({ level: "warn", message: `Bateria baixa: ${s.battery.toFixed(2)}V` });
  }

  // motor currents (A) — higher |x| is worse
  [s.current.m1, s.current.m2, s.current.m3, s.current.m4].forEach((c, i) => {
    const ac = Math.abs(c);
    if (ac >= t.currentCritical) {
      alerts.push({ level: "critical", message: `CORRENTE CRÍTICA M${i + 1}: ${signed(c)}A` });
    } else if (ac >= t.currentWarn) {
      alerts.push({ level: "warn", message: `Corrente elevada M${i + 1}: ${signed(c)}A` });
    }
  });

  // capacitor / kick charge (%) — higher is worse
  if (s.kickLoad >= t.capacityCritical) {
    alerts.push({ level: "critical", message: `CAPACITOR CRÍTICO: ${s.kickLoad.toFixed(0)}%` });
  } else if (s.kickLoad >= t.capacityWarn) {
    alerts.push({ level: "warn", message: `Capacitor carregado: ${s.kickLoad.toFixed(0)}%` });
  }

  return alerts;
}
