/**
 * paths.ts
 * The only place that knows where things live on disk.
 *
 * - RESOURCES_DIR: read-only files shipped with the app (proto/, frontend/dist/).
 * - DATA_DIR: files that must survive updates (.env, settings, logs, robot table).
 *
 * Both default to the repository root: the nearest folder above this file
 * with a package.json (this file runs from backend/config/ or, bundled, from
 * build/). The desktop app overrides them with TELEMETRY_RESOURCES_DIR /
 * TELEMETRY_DATA_DIR. Import env.ts (which loads .env) before this module is
 * used from an entry point.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function findRoot(start: string): string {
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    if (path.dirname(dir) === dir) return start;
  }
}

const ROOT = findRoot(path.dirname(fileURLToPath(import.meta.url)));

function fromEnv(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value ? path.resolve(value) : fallback;
}

export const RESOURCES_DIR = fromEnv("TELEMETRY_RESOURCES_DIR", ROOT);
export const DATA_DIR = fromEnv("TELEMETRY_DATA_DIR", ROOT);

export const PROTO_DIR = path.join(RESOURCES_DIR, "proto");
export const WEB_DIST_DIR = path.join(RESOURCES_DIR, "frontend", "dist");
export const ENV_FILE = fromEnv("TELEMETRY_ENV_FILE", path.join(DATA_DIR, ".env"));

// Functions: .env may set these, and it is loaded after this module is evaluated.
export const logsDir = (): string => fromEnv("TELEMETRY_LOGS_DIR", path.join(DATA_DIR, "logs"));
export const settingsPath = (): string => fromEnv("TELEMETRY_SETTINGS_PATH", path.join(DATA_DIR, "settings.json"));
/** Point TELEMETRY_ROBOT_TABLE at ssl-pi's generated/namingResolution/robot_table.json to share it. */
export const robotTablePath = (): string => fromEnv("TELEMETRY_ROBOT_TABLE", path.join(DATA_DIR, "robot_table.json"));
