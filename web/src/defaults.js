/**
 * defaults.js
 * Fallback thresholds/scales used until /api/config arrives (shared by pages).
 */

export const DEFAULT_THRESHOLDS = {
  batteryWarn: 16.0,
  batteryCritical: 15.5,
  capacityWarn: 40,
  capacityCritical: 70,
  currentWarn: 20,
  currentCritical: 32,
};

export const DEFAULT_SCALES = {
  batteryFull: 16.8,
  batteryEmpty: 14.0,
  currentMax: 40,
  motorSpeedMax: 200,
  bodySpeedMax: 5,
};
