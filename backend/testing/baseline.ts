/**
 * baseline.ts
 * Reference results per robot ("the before" that any change is compared against) and
 * the list of recorded test runs. A baseline is the Testing page's session summary
 * (mean ± sd per profile and speed) saved as logs/baselines/robot-<id>.json.
 */

import fs from "node:fs";
import path from "node:path";
import { LOGS_DIR, logPath } from "../recording/recorder";
import { TESTS_DIR, type TestSidecar } from "./testLog";

export const BASELINES_DIR = path.join(LOGS_DIR, "baselines");

export interface BaselineStat {
  m: number;
  sd: number;
  n: number;
}

export interface Baseline {
  robotId: number;
  label: string;
  savedAt: number;
  // "square ×1" → metric key → mean ± sd
  groups: Record<string, Record<string, BaselineStat>>;
  logIds: string[];
}

function baselinePath(robotId: number): string | null {
  return Number.isInteger(robotId) && robotId >= 0 && robotId < 64 ? path.join(BASELINES_DIR, `robot-${robotId}.json`) : null;
}

export function readBaseline(robotId: number): Baseline | null {
  const p = baselinePath(robotId);
  if (!p || !fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as Baseline;
  } catch {
    return null;
  }
}

export function saveBaseline(robotId: number, input: Partial<Baseline>): Baseline {
  const p = baselinePath(robotId);
  if (!p) throw new Error("invalid robot id");
  if (!input.groups || typeof input.groups !== "object" || !Object.keys(input.groups).length) throw new Error("baseline needs at least one group");
  const baseline: Baseline = {
    robotId,
    label: String(input.label ?? "").slice(0, 200),
    savedAt: Date.now(),
    groups: input.groups,
    logIds: Array.isArray(input.logIds) ? input.logIds.map(String).slice(0, 500) : [],
  };
  fs.mkdirSync(BASELINES_DIR, { recursive: true });
  fs.writeFileSync(p, JSON.stringify(baseline, null, 2));
  return baseline;
}

export interface TestRunInfo {
  id: string;
  robotId: number;
  profile: string;
  factor: number;
  repetition: number | null;
  feedbackPeriodMs: number;
  firmware: string | null;
  createdAt: number;
}

/** Test runs that still have their recording, newest first. */
export function listTestRuns(): TestRunInfo[] {
  if (!fs.existsSync(TESTS_DIR)) return [];
  const runs: TestRunInfo[] = [];
  for (const file of fs.readdirSync(TESTS_DIR)) {
    if (!file.endsWith(".json")) continue;
    const id = file.slice(0, -5);
    if (!logPath(id)) continue;
    try {
      const s = JSON.parse(fs.readFileSync(path.join(TESTS_DIR, file), "utf8")) as TestSidecar;
      runs.push({
        id, robotId: s.robotId, profile: s.profile, factor: s.factor, repetition: s.repetition ?? null,
        feedbackPeriodMs: s.feedbackPeriodMs, firmware: s.firmware ?? null, createdAt: s.createdAt,
      });
    } catch { /* skip unreadable sidecar */ }
  }
  return runs.sort((a, b) => b.createdAt - a.createdAt);
}
