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

  // Motor current is disabled at the parser/UI layer because the firmware /
  // Raspberry current path is not reliable yet. Do not generate current alerts
  // until current telemetry is re-enabled end-to-end.

  // capacitor / kick charge (%) — higher is worse
  if (s.kickLoad >= t.capacityCritical) {
    alerts.push({ level: "critical", message: `CAPACITOR CRÍTICO: ${s.kickLoad.toFixed(0)}%` });
  } else if (s.kickLoad >= t.capacityWarn) {
    alerts.push({ level: "warn", message: `Capacitor carregado: ${s.kickLoad.toFixed(0)}%` });
  }

  return alerts;
}
