/**
 * settings.ts
 * Mutable, file-persisted runtime settings. Defaults come from config.ts; the
 * user can edit them from the Settings page (POST /api/config). The alert engine
 * and the /api/config payload read the *current* settings, so edits take effect
 * live (new thresholds change alerting on the next packet).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_ROBOTS, SCALES, THRESHOLDS } from "./config";

const here = path.dirname(fileURLToPath(import.meta.url));
const SETTINGS_PATH = path.resolve(here, "../settings.json");

export interface Thresholds {
  batteryWarn: number;
  batteryCritical: number;
  capacityWarn: number;
  capacityCritical: number;
  currentWarn: number;
  currentCritical: number;
}

export interface Scales {
  batteryFull: number;
  batteryEmpty: number;
  currentMax: number;
  motorSpeedMax: number;
  bodySpeedMax: number;
}

export type TeamColor = "blue" | "yellow";

export interface Settings {
  thresholds: Thresholds;
  scales: Scales;
  maxRobots: number;
  names: Record<string, string>;
  team: TeamColor; // which team's robots (on the vision field) are "ours"
}

const DEFAULT_NAMES: Record<string, string> = {
  "0": "Faaaa",
  "1": "bob esponja",
  "2": "bino",
  "3": "rampa",
  "4": "aqui pra tu",
  "5": "paixinho",
  "6": "se faz de burro",
  "7": "wifi",
  "8": "dojdo",
  "9": "tigrinho",
  "10": "beijo",
  "11": "besta fera",
};

function defaults(): Settings {
  return {
    thresholds: { ...THRESHOLDS },
    scales: { ...SCALES },
    maxRobots: MAX_ROBOTS,
    names: { ...DEFAULT_NAMES },
    team: "blue",
  };
}

const num = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

const clampInt = (v: unknown, lo: number, hi: number, fallback: number): number => {
  const n = Math.round(num(v, fallback));
  return Math.max(lo, Math.min(hi, n));
};

function normalize(input: Partial<Settings> | undefined, base: Settings): Settings {
  const t = (input?.thresholds ?? {}) as Partial<Thresholds>;
  const s = (input?.scales ?? {}) as Partial<Scales>;
  return {
    thresholds: {
      batteryWarn: num(t.batteryWarn, base.thresholds.batteryWarn),
      batteryCritical: num(t.batteryCritical, base.thresholds.batteryCritical),
      capacityWarn: num(t.capacityWarn, base.thresholds.capacityWarn),
      capacityCritical: num(t.capacityCritical, base.thresholds.capacityCritical),
      currentWarn: num(t.currentWarn, base.thresholds.currentWarn),
      currentCritical: num(t.currentCritical, base.thresholds.currentCritical),
    },
    scales: {
      batteryFull: num(s.batteryFull, base.scales.batteryFull),
      batteryEmpty: num(s.batteryEmpty, base.scales.batteryEmpty),
      currentMax: num(s.currentMax, base.scales.currentMax),
      motorSpeedMax: num(s.motorSpeedMax, base.scales.motorSpeedMax),
      bodySpeedMax: num(s.bodySpeedMax, base.scales.bodySpeedMax),
    },
    maxRobots: clampInt(input?.maxRobots, 1, 64, base.maxRobots),
    names: { ...base.names, ...(input?.names ?? {}) },
    team: input?.team === "yellow" || input?.team === "blue" ? input.team : base.team,
  };
}

function load(): Settings {
  try {
    if (fs.existsSync(SETTINGS_PATH)) {
      const saved = JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf8"));
      return normalize(saved, defaults());
    }
  } catch {
    /* fall back to defaults */
  }
  return defaults();
}

let current: Settings = load();

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  current = normalize(patch, current);
  try {
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(current, null, 2));
  } catch {
    /* persistence is best-effort */
  }
  return current;
}
