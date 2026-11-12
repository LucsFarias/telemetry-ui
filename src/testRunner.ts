/**
 * testRunner.ts
 * Runs one movement test in the backend (not the browser, whose timers are throttled
 * in background tabs): warm-up zeros, the profile steps, a recorded zero tail. Each run
 * gets its own recording plus a sidecar with the exact step start times (testLog.ts),
 * so metrics.ts can analyze it right after. Same timing as ssl-embedded testMenu.py.
 *
 * Safety: refuses to start, and aborts, while GAME ON or replay is active; the robot's
 * command is cleared at the end, on stop and on error (the firmware also brakes on its
 * own after 300 ms without commands).
 */

import type { Collector } from "./collector";
import { getSettings } from "./settings";
import { writeSidecar, type TestStepRecord } from "./testLog";

const HEARTBEAT_MS = 20;
const WARMUP_MS = 1000; // zeros first: the ssl-pi forwarder drops the first moments of a stream
const TAIL_MS = 1000; // zeros after the last step, recorded, so the robot has stopped
const STOP_ZEROS_MS = 300; // zeros on stop/error before the command is cleared
const MAX_STEPS = 2000;
const MAX_TOTAL_MS = 10 * 60 * 1000;

export interface TestStep {
  vx: number;
  vy: number;
  w: number;
  durationMs: number;
}

export interface TestRunRequest {
  robotId: number;
  steps: TestStep[];
  name?: string;
  profile?: string;
  factor?: number;
  feedbackPeriodMs?: number;
  repetition?: number;
  firmware?: string;
}

export type TestState = "idle" | "running" | "done" | "stopped" | "error";

export interface TestStatus {
  state: TestState;
  robotId: number | null;
  profile: string;
  factor: number;
  repetition: number | null;
  phase: "warmup" | "step" | "tail" | null;
  stepIndex: number;
  stepCount: number;
  command: { vx: number; vy: number; w: number } | null;
  startedAt: number | null;
  elapsedMs: number;
  totalMs: number;
  logId: string | null;
  error: string | null;
}

const finite = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export class TestRunner {
  private st: TestStatus = TestRunner.idle();
  private abort = false;

  constructor(private readonly collector: Collector) {}

  private static idle(): TestStatus {
    return {
      state: "idle", robotId: null, profile: "", factor: 1, repetition: null, phase: null, stepIndex: -1,
      stepCount: 0, command: null, startedAt: null, elapsedMs: 0, totalMs: 0, logId: null, error: null,
    };
  }

  status(): TestStatus {
    const s = { ...this.st };
    if (s.state === "running" && s.startedAt) s.elapsedMs = Date.now() - s.startedAt;
    return s;
  }

  private lockReason(): string | null {
    if (getSettings().gameOn) return "controls locked while the game is on";
    if (this.collector.replayStatus()?.active) return "controls locked while replay is active";
    return null;
  }

  /** Validates and starts a run in the background. Throws with a user-facing message. */
  start(req: TestRunRequest): TestStatus {
    if (this.st.state === "running") throw new Error("a test is already running");
    const lock = this.lockReason();
    if (lock) throw new Error(lock);
    if (this.collector.record.status().recording) throw new Error("stop the current recording first (each test gets its own log)");
    const robotId = Math.round(finite(req.robotId, -1));
    if (robotId < 0 || robotId > 63) throw new Error("invalid robot id");
    const steps = (Array.isArray(req.steps) ? req.steps : []).map((s) => ({
      vx: finite(s.vx), vy: finite(s.vy), w: finite(s.w), durationMs: Math.max(0, Math.round(finite(s.durationMs))),
    }));
    if (!steps.length || steps.length > MAX_STEPS) throw new Error("profile needs 1 to 2000 steps");
    const totalMs = WARMUP_MS + steps.reduce((a, s) => a + s.durationMs, 0) + TAIL_MS;
    if (totalMs > MAX_TOTAL_MS) throw new Error("profile longer than 10 minutes");

    this.abort = false;
    this.st = {
      ...TestRunner.idle(),
      state: "running", robotId, profile: req.profile ?? "custom", factor: finite(req.factor, 1),
      repetition: req.repetition ?? null, phase: "warmup", stepCount: steps.length, startedAt: Date.now(), totalMs,
    };
    void this.run(robotId, steps, req);
    return this.status();
  }

  stop(): TestStatus {
    if (this.st.state === "running") this.abort = true;
    return this.status();
  }

  private send(robotId: number, vx: number, vy: number, w: number, feedbackPeriodMs: number): void {
    this.collector.commands.set({ id: robotId, vx, vy, w, feedbackPeriodMs });
    this.st.command = { vx, vy, w };
  }

  /** Holds a command for durationMs, refreshing it so the sender never drops it. */
  private async hold(robotId: number, cmd: [number, number, number], durationMs: number, fbMs: number): Promise<void> {
    const end = Date.now() + durationMs;
    this.send(robotId, cmd[0], cmd[1], cmd[2], fbMs);
    while (Date.now() < end) {
      if (this.abort) throw new Error("stopped");
      const lock = this.lockReason();
      if (lock) throw new Error(lock);
      await new Promise((r) => setTimeout(r, Math.min(HEARTBEAT_MS, Math.max(0, end - Date.now()))));
      this.send(robotId, cmd[0], cmd[1], cmd[2], fbMs);
    }
  }

  private async run(robotId: number, steps: TestStep[], req: TestRunRequest): Promise<void> {
    const fbMs = Math.max(0, Math.round(finite(req.feedbackPeriodMs)));
    const started = this.collector.record.start(req.name || `${req.profile ?? "test"}_r${robotId}`);
    const logId = started.id;
    this.st.logId = logId;
    const records: TestStepRecord[] = [];
    try {
      await this.hold(robotId, [0, 0, 0], WARMUP_MS, fbMs);
      this.st.phase = "step";
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        this.st.stepIndex = i;
        records.push({ start: Date.now() / 1000, vx: s.vx, vy: s.vy, w: s.w, durationMs: s.durationMs });
        await this.hold(robotId, [s.vx, s.vy, s.w], s.durationMs, fbMs);
      }
      this.st.phase = "tail";
      records.push({ start: Date.now() / 1000, vx: 0, vy: 0, w: 0, durationMs: TAIL_MS });
      await this.hold(robotId, [0, 0, 0], TAIL_MS, fbMs);
      this.st.state = "done";
    } catch (e) {
      const msg = (e as Error).message;
      this.st.state = msg === "stopped" ? "stopped" : "error";
      this.st.error = msg === "stopped" ? null : msg;
      // keep the zero tail in the log so an interrupted run still shows the stop
      records.push({ start: Date.now() / 1000, vx: 0, vy: 0, w: 0, durationMs: 0 });
    } finally {
      // explicit zeros so the stop survives packet loss, unless control got locked
      if (!this.lockReason()) {
        const end = Date.now() + STOP_ZEROS_MS;
        while (Date.now() < end) {
          this.send(robotId, 0, 0, 0, fbMs);
          await new Promise((r) => setTimeout(r, HEARTBEAT_MS));
        }
      }
      this.collector.commands.clear(robotId);
      this.st.phase = null;
      this.st.command = null;
      this.st.elapsedMs = this.st.startedAt ? Date.now() - this.st.startedAt : 0;
      this.collector.record.stop();
      if (logId) {
        writeSidecar(logId, {
          robotId, team: getSettings().team, profile: req.profile ?? "custom", factor: finite(req.factor, 1), feedbackPeriodMs: fbMs,
          repetition: req.repetition, firmware: typeof req.firmware === "string" && req.firmware.trim() ? req.firmware.trim().slice(0, 64) : undefined,
          steps: records, createdAt: Date.now(),
        });
      }
    }
  }
}
