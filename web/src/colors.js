/**
 * colors.js
 * Maps telemetry values to colors using the backend thresholds, so the UI
 * coloring matches the Node alert engine exactly.
 *   - battery:  lower is worse
 *   - capacity: higher is worse
 *   - current:  higher |x| is worse
 *   - speed:    neutral (no alert dimension) -> single accent color
 */

export const GREEN = "#33c46a";
export const YELLOW = "#e0a92e";
export const RED = "#e4484a";
export const CYAN = "#5aa9e6";

export function batteryColor(v, t) {
  if (v <= t.batteryCritical) return RED;
  if (v <= t.batteryWarn) return YELLOW;
  return GREEN;
}

export function capacityColor(v, t) {
  if (v >= t.capacityCritical) return RED;
  if (v >= t.capacityWarn) return YELLOW;
  return GREEN;
}

export function currentColor(v, t) {
  const a = Math.abs(v);
  if (a >= t.currentCritical) return RED;
  if (a >= t.currentWarn) return YELLOW;
  return GREEN;
}

export const speedColor = () => CYAN;
