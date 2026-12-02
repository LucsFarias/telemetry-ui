/**
 * alerts.ts
 * Evaluates a RobotSnapshot against the configured thresholds and produces a
 * list of Alert. Mirrors telemetry_monitor/telemetry/alert_engine.py.
 */

import { getSettings, type Thresholds } from "../config/settings";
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

  // kicker capacitor: ~75 % is the normal charged state (see config.ts); only a
  // charge above the firmware's cut-off is a problem
  if (s.kickLoad >= t.capacitorOver) {
    alerts.push({ level: "critical", message: `CAPACITOR ACIMA DO LIMITE: ${s.kickLoad.toFixed(0)}% (a carga não desligou?)` });
  }

  return alerts;
}
