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
import {
  MAX_ROBOTS,
  SCALES,
  THRESHOLDS,
  MULTICAST_GROUP,
  RECEIVE_PORT,
  VISION_GROUP,
  VISION_PORT,
  CONTROL_GROUP,
  CONTROL_PORT,
  HTTP_PORT,
} from "./config";
import { realInterfaces } from "./receiver";

const here = path.dirname(fileURLToPath(import.meta.url));
const configuredSettingsPath = process.env.TELEMETRY_SETTINGS_PATH?.trim();
const SETTINGS_PATH = configuredSettingsPath
  ? path.resolve(configuredSettingsPath)
  : path.resolve(here, "../settings.json");
const configuredHttpPort = Number(process.env.TELEMETRY_HTTP_PORT);
const RUNTIME_HTTP_PORT = Number.isInteger(configuredHttpPort) && configuredHttpPort >= 1 && configuredHttpPort <= 65535
  ? configuredHttpPort
  : null;

export interface Thresholds {
  batteryWarn: number;
  batteryCritical: number;
  kickReady: number;
  capacitorOver: number;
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
export type TeamMode = "auto" | "manual";

/** Group+port pair for a UDP multicast channel. */
export interface Endpoint {
  group: string;
  port: number;
  interfaceIp?: string;
}

export interface Network {
  telemetry: Endpoint;      // robot Feedback in
  vision: Endpoint;         // SSL-Vision in
  control: Endpoint;        // WrapperMessage.command in/out
  gameController: Endpoint; // SSL Game-Controller referee in
  replayVision: Endpoint;   // optional replay SSL-Vision out
  replayGameController: Endpoint; // optional replay Game-Controller out
  httpPort: number;         // read-only in the running process, but stored for reference / next start
}

export interface Settings {
  thresholds: Thresholds;
  scales: Scales;
  maxRobots: number;
  names: Record<string, string>;
  team: TeamColor; // which team's robots (on the vision field) are "ours"
  teamMode: TeamMode; // auto follows Game Controller team names; manual keeps team
  network: Network;
  gameOn: boolean; // when true, backend refuses to forward robot control commands
  replayBroadcast: boolean; // when true, replay re-emits vision/referee to replay endpoints
  visionFilter: boolean; // when true, SSL-Vision detections go through the Kalman filter (visionFilter.ts)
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
  // Skip WSL / Hyper-V / VPN / loopback adapters: on Windows they sort first
  // and used to become the default vision/GC interface, which never receives.
  const interfaces = realInterfaces();
  const isWifi = (n: string) => /^(en0|wi-?fi|wlan|wlp|wireless)/i.test(n);
  const wifi = interfaces.find((iface) => isWifi(iface.name)) ?? interfaces[0];
  const ethernet = interfaces.find((iface) => iface.name !== wifi?.name) ?? wifi;
  const robotIface = wifi?.address;
  const fieldIface = ethernet?.address;
  return {
    thresholds: { ...THRESHOLDS },
    scales: { ...SCALES },
    maxRobots: MAX_ROBOTS,
    names: { ...DEFAULT_NAMES },
    team: "blue",
    teamMode: "auto",
    network: {
      telemetry:      { group: MULTICAST_GROUP, port: RECEIVE_PORT, interfaceIp: robotIface },
      vision:         { group: VISION_GROUP,    port: VISION_PORT, interfaceIp: fieldIface },
      control:        { group: CONTROL_GROUP,   port: CONTROL_PORT, interfaceIp: robotIface },
      gameController: { group: "224.5.23.1",    port: 10003, interfaceIp: fieldIface },
      replayVision:   { group: VISION_GROUP,    port: 11006, interfaceIp: fieldIface },
      replayGameController: { group: "224.5.23.1", port: 11003, interfaceIp: fieldIface },
      httpPort:  RUNTIME_HTTP_PORT ?? HTTP_PORT,
    },
    gameOn: false,
    replayBroadcast: false,
    visionFilter: false,
  };
}

const num = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

const clampInt = (v: unknown, lo: number, hi: number, fallback: number): number => {
  const n = Math.round(num(v, fallback));
  return Math.max(lo, Math.min(hi, n));
};

/** Very loose IPv4 validator — good enough for a multicast group input. */
function isIPv4(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const parts = s.split(".");
  if (parts.length !== 4) return false;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

function normEndpoint(input: Partial<Endpoint> | undefined, base: Endpoint): Endpoint {
  const hasInterfaceIp = !!input && Object.prototype.hasOwnProperty.call(input, "interfaceIp");
  const interfaceIp = hasInterfaceIp
    ? (input?.interfaceIp === "" ? "" : isIPv4(input?.interfaceIp) ? input.interfaceIp : undefined)
    : base.interfaceIp;
  return {
    group: isIPv4(input?.group) ? input.group : base.group,
    port: clampInt(input?.port, 1, 65535, base.port),
    ...(interfaceIp !== undefined ? { interfaceIp } : {}),
  };
}

function normalize(input: Partial<Settings> | undefined, base: Settings): Settings {
  const t = (input?.thresholds ?? {}) as Partial<Thresholds>;
  const s = (input?.scales ?? {}) as Partial<Scales>;
  return {
    thresholds: {
      batteryWarn: num(t.batteryWarn, base.thresholds.batteryWarn),
      batteryCritical: num(t.batteryCritical, base.thresholds.batteryCritical),
      // capacityWarn/capacityCritical (old, inverted meaning) are dropped on purpose
      kickReady: num(t.kickReady, base.thresholds.kickReady),
      capacitorOver: num(t.capacitorOver, base.thresholds.capacitorOver),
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
    teamMode: input?.teamMode === "manual" || input?.teamMode === "auto" ? input.teamMode : base.teamMode,
    network: {
      telemetry:      normEndpoint(input?.network?.telemetry,      base.network.telemetry),
      vision:         normEndpoint(input?.network?.vision,         base.network.vision),
      control:        normEndpoint(input?.network?.control,        base.network.control),
      gameController: normEndpoint(input?.network?.gameController, base.network.gameController),
      replayVision:   normEndpoint(input?.network?.replayVision,   base.network.replayVision),
      replayGameController: normEndpoint(input?.network?.replayGameController, base.network.replayGameController),
      httpPort:  RUNTIME_HTTP_PORT ?? clampInt(input?.network?.httpPort, 1, 65535, base.network.httpPort),
    },
    gameOn: typeof input?.gameOn === "boolean" ? input.gameOn : base.gameOn,
    replayBroadcast: typeof input?.replayBroadcast === "boolean" ? input.replayBroadcast : base.replayBroadcast,
    visionFilter: typeof input?.visionFilter === "boolean" ? input.visionFilter : base.visionFilter,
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

/** Listeners are notified after every updateSettings() with (next, prev). */
type SettingsListener = (next: Settings, prev: Settings) => void;
const listeners = new Set<SettingsListener>();

export function getSettings(): Settings {
  return current;
}

export function onSettingsChange(fn: SettingsListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const prev = current;
  const next = normalize(patch, current);
  current = next;
  try {
    fs.mkdirSync(path.dirname(SETTINGS_PATH), { recursive: true });
    fs.writeFileSync(SETTINGS_PATH, JSON.stringify(current, null, 2));
  } catch {
    /* persistence is best-effort */
  }
  for (const l of listeners) {
    try { l(next, prev); } catch (e) { console.error("settings listener error:", e); }
  }
  return current;
}

/** True iff any part of the (multicast) network config changed. */
export function networkChanged(a: Settings, b: Settings): boolean {
  const eqEp = (x: Endpoint, y: Endpoint) => x.group === y.group && x.port === y.port && (x.interfaceIp ?? "") === (y.interfaceIp ?? "");
  return !eqEp(a.network.telemetry, b.network.telemetry)
      || !eqEp(a.network.vision,    b.network.vision)
      || !eqEp(a.network.control,   b.network.control)
      || !eqEp(a.network.gameController, b.network.gameController);
}
