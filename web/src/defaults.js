/**
 * defaults.js
 * Fallback thresholds/scales used until /api/config arrives (shared by pages).
 */

export const DEFAULT_THRESHOLDS = {
  batteryWarn: 16.0,
  batteryCritical: 15.5,
  kickReady: 65,      // % — can kick (firmware DEFAULT_MIN_CHARGE)
  capacitorOver: 80,  // % — charge did not stop (MAX_CHARGE 75 + margin)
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

export const DEFAULT_NAMES = {
  0: "Faaaa",
  1: "bob esponja",
  2: "bino",
  3: "rampa",
  4: "aqui pra tu",
  5: "paixinho",
  6: "se faz de burro",
  7: "wifi",
  8: "dojdo",
  9: "tigrinho",
  10: "beijo",
  11: "besta fera",
};

export const robotName = (names, id) => (names && names[id]) || `Robot ${id}`;
