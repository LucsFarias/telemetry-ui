/**
 * env.ts
 * Loads .env (git-ignored) into process.env before any module
 * reads it, so `npm start` / `npm run dev` see TELEMETRY_TOKEN and
 * TELEMETRY_UI_PORT like start-live.ps1 and compose.live.yml do.
 * Variables already set in the environment win (process.loadEnvFile does not
 * override them). Import this first in entry points.
 */

import fs from "node:fs";
import { ENV_FILE } from "./paths";

if (fs.existsSync(ENV_FILE) && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(ENV_FILE);
  } catch (e) {
    console.warn(`could not read ${ENV_FILE}:`, (e as Error).message);
  }
}
