/**
 * status.js
 * Shared robot status derivation (used by the rail and detail header).
 */

export function robotStatus(data) {
  if (!data) return "empty";
  if (!data.online) return "offline";
  if (data.alerts.some((a) => a.level === "critical")) return "critical";
  if (data.alerts.length) return "warn";
  return "ok";
}
