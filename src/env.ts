/**
 * env.ts
 * Loads telemetry-ui/.env (git-ignored) into process.env before any module
 * reads it, so `npm start` / `npm run dev` see TELEMETRY_TOKEN and
 * TELEMETRY_UI_PORT like start-live.ps1 and compose.live.yml do.
 * Variables already set in the environment win (process.loadEnvFile does not
 * override them). Import this first in entry points.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const envPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".env");
if (fs.existsSync(envPath) && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(envPath);
  } catch (e) {
    console.warn(`could not read ${envPath}:`, (e as Error).message);
  }
}
