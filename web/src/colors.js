/**
 * colors.js
 * Maps telemetry values to alert colors using the backend thresholds, so the UI
 * coloring matches the Node alert engine exactly.
 */

export const GREEN = "#33c46a";
export const YELLOW = "#e0a92e";
export const RED = "#e4484a";

export function batteryColor(v, t) {
  if (v <= t.batteryCritical) return RED;
  if (v <= t.batteryWarn) return YELLOW;
  return GREEN;
}

export function magnitudeColor(v, warn, crit) {
  const a = Math.abs(v);
  if (a >= crit) return RED;
  if (a >= warn) return YELLOW;
  return GREEN;
}

export function kickColor(v, t) {
  return v >= t.kickloadWarn ? YELLOW : GREEN;
}
