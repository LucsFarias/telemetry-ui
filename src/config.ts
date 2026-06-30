/**
 * config.ts
 * Single source for network + alert thresholds.
 * Mirrors telemetry_monitor/config/settings.py so the Node monitor behaves
 * identically to the Python one.
 */

// network
export const MULTICAST_GROUP = "224.0.1.99";
export const RECEIVE_PORT = 19903;

// a robot is considered offline if no packet arrived within this window
export const STALE_MS = 2000;

// http / streaming
export const HTTP_PORT = 8080;
export const PUSH_HZ = 10; // SSE snapshots pushed per second
export const MAX_ROBOTS = 16;

// alert thresholds
export const THRESHOLDS = {
  batteryWarn: 9.5, // V  — below this -> warn
  batteryCritical: 8.0, // V  — below this -> critical
  currentWarn: 5.0, // A  — per motor
  currentCritical: 8.0, // A  — per motor
  velocityWarn: 3.0, // u/s — per motor
  velocityCritical: 5.0, // u/s — per motor
  kickloadWarn: 90.0, // %  — kick charge
} as const;
