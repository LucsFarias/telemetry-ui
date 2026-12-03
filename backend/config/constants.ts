/**
 * config.ts
 * Single source for network + alert thresholds.
 * Mirrors telemetry_monitor/config/settings.py so the Node monitor behaves
 * identically to the Python one.
 */

// network — robot feedback (telemetry)
export const MULTICAST_GROUP = "224.0.1.99";
export const RECEIVE_PORT = 19903;

// network — outbound control (WrapperMessage.command). Same multicast group
// as feedback but the raspberry pi listens on FROM_UNIFICATION_PORT=19901,
// see ssl-embedded/python/src/networkConstants.py.
export const CONTROL_GROUP = "224.0.1.99";
export const CONTROL_PORT = 19901;

// how often we resend the latest velocity to keep the robot moving.
// Match ssl-embedded/python/scripts/test.py (100 Hz) so manual control has the
// same responsiveness as the direct Python sender.
export const CONTROL_SEND_HZ = 100;

// stop the robot automatically if the UI has not touched the command in this
// long (fail-safe if the browser tab freezes or the network drops).
export const CONTROL_STALE_MS = 500;

// network — SSL-Vision (field positions). Standard SSL multicast for
// SSL_WrapperPacket (detection + geometry). Matches ssl-vision-client defaults.
export const VISION_GROUP = "224.5.23.2";
export const VISION_PORT = 10006;
// vision detections arrive at ~30-60 Hz; drop a robot/ball from the field view
// after this much silence, and mark the whole field feed offline.
export const VISION_STALE_MS = 3000;

// Robots usually report around 1 Hz, but real matches showed repeated 3-5s
// feedback gaps during otherwise healthy operation. Keep a grace period so the
// UI does not blink offline on missed bursts; true dropouts still show offline.
export const STALE_MS = 7000;

// Version shown in Settings: build-backend.mjs writes package.json's version in
// (the one the desktop installer carries); `npm run dev`/`serve` read it from npm.
declare const __APP_VERSION__: string | undefined;
export const APP_VERSION: string =
  (typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : process.env.npm_package_version) ?? "dev";

// http / streaming
export const HTTP_PORT = 8080;
export const PUSH_HZ = 10; // SSE snapshots pushed per second
export const MAX_ROBOTS = 16;

// scales / physical limits — full-scale for bars and over-limit checks
export const SCALES = {
  batteryFull: 16.8, // V at 100% battery bar
  batteryEmpty: 14.8, // V at 0% battery bar
  currentMax: 20, // A  — motor current bar full-scale (|x|)
  motorSpeedMax: 200, // rad/s — motor speed bar full-scale (|x|)
  bodySpeedMax: 10, // m/s — vx / vy limit
} as const;

// alert thresholds — battery: LOWER is worse.
// Kicker capacitor (ssl-embedded lib/Kicker, lib/Utils/utils.h): the robot
// reports the charge as a fraction of the capacitor's full-scale voltage and
// stops charging at MAX_CHARGE = 0.75; it only kicks above DEFAULT_MIN_CHARGE
// = 0.65 (0.3 during ball placement). So ~75 % is the normal "ready" state, not
// a problem: only a charge clearly above MAX_CHARGE (+ MAX_CHARGE_MARGIN) means
// the charge cut-off failed.
// Current thresholds are still persisted for raw-current visualization, but
// current alerts stay disabled until the sensor path is calibrated end-to-end.
export const THRESHOLDS = {
  batteryWarn: 16.0, // V  — at/below -> warn
  batteryCritical: 15.5, // V  — at/below -> critical
  kickReady: 65.0, // %  — at/above -> can kick (DEFAULT_MIN_CHARGE)
  capacitorOver: 85.0, // % — at/above -> critical: charge did not stop (MAX_CHARGE + margin)
  currentWarn: 20.0, // A  — |x| at/above -> warn
  currentCritical: 32.0, // A  — |x| at/above -> critical
} as const;
