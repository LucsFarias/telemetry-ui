/**
 * colors.js
 * Maps telemetry values to colors using the backend thresholds, so the UI
 * coloring matches the Node alert engine exactly.
 *   - battery:  lower is worse
 *   - capacitor: ready (green) at/above kickReady, red only above capacitorOver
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

const MUTED = "#7c8194";
export const CAPACITOR_EMPTY = 10; // % — firmware NO_LOAD (0.1)

/** "over" | "ready" | "charging" | "empty", from the firmware's kicker limits. */
export function capacitorState(v, t) {
  const ready = t.kickReady ?? 65;
  const over = t.capacitorOver ?? 80;
  if (v >= over) return "over";
  if (v >= ready) return "ready";
  if (v >= CAPACITOR_EMPTY) return "charging";
  return "empty";
}

export const CAPACITOR_LABEL = { over: "over limit", ready: "ready to kick", charging: "charging", empty: "empty" };

export function capacityColor(v, t) {
  const st = capacitorState(v, t);
  if (st === "over") return RED;
  if (st === "ready") return GREEN;
  if (st === "charging") return YELLOW;
  return MUTED;
}

export function currentColor(v, t) {
  const a = Math.abs(v);
  if (a >= t.currentCritical) return RED;
  if (a >= t.currentWarn) return YELLOW;
  return GREEN;
}

export const speedColor = () => CYAN;
