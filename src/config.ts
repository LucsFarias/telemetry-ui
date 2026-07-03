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
// ssl-embedded's test.py uses 100 Hz; 30 Hz is enough with the pi's forwarder
// and keeps CPU/bandwidth low.
export const CONTROL_SEND_HZ = 30;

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

// alert thresholds — battery: LOWER is worse; capacity/stall: HIGHER is worse.
// Current thresholds are still persisted for raw-current visualization, but
// current alerts stay disabled until the sensor path is calibrated end-to-end.
export const THRESHOLDS = {
  batteryWarn: 16.0, // V  — at/below -> warn
  batteryCritical: 15.5, // V  — at/below -> critical
  capacityWarn: 40.0, // %  — at/above -> warn
  capacityCritical: 70.0, // %  — at/above -> critical
  currentWarn: 20.0, // A  — |x| at/above -> warn
  currentCritical: 32.0, // A  — |x| at/above -> critical
  stallDesiredMin: 10.0, // rad/s — desired wheel speed high enough to care
  stallSpeedMax: 2.0, // rad/s — measured wheel speed considered stopped
  stallPwmMin: 40.0, // pwm — controller effort high enough to flag stall risk
} as const;
