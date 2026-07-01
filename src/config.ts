/**
 * config.ts
 * Single source for network + alert thresholds.
 * Mirrors telemetry_monitor/config/settings.py so the Node monitor behaves
 * identically to the Python one.
 */

// network
export const MULTICAST_GROUP = "224.0.1.99";
export const RECEIVE_PORT = 19903;

// robots report ~1 Hz; consider a robot offline only after 2s of silence
// (tolerates one missed packet)
export const STALE_MS = 2000;

// http / streaming
export const HTTP_PORT = 8080;
export const PUSH_HZ = 10; // SSE snapshots pushed per second
export const MAX_ROBOTS = 16;

// scales / physical limits — full-scale for bars and over-limit checks
export const SCALES = {
  batteryFull: 16.8, // V at 100% battery bar
  batteryEmpty: 14.0, // V at 0% battery bar
  currentMax: 40, // A  — motor current bar full-scale (|x|)
  motorSpeedMax: 200, // rad/s — motor speed bar full-scale (|x|)
  bodySpeedMax: 5, // m/s — vx / vy limit
} as const;

// alert thresholds — battery: LOWER is worse; capacity & current: HIGHER is worse
export const THRESHOLDS = {
  batteryWarn: 16.0, // V  — at/below -> warn
  batteryCritical: 15.5, // V  — at/below -> critical
  capacityWarn: 40.0, // %  — at/above -> warn
  capacityCritical: 70.0, // %  — at/above -> critical
  currentWarn: 20.0, // A  — |x| at/above -> warn
  currentCritical: 32.0, // A  — |x| at/above -> critical
} as const;
