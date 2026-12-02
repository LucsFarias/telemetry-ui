/**
 * commandLog.ts
 * Display-only record of the last robot command seen per robot id: what this
 * backend sent (sender tap), what other computers sent on the control
 * multicast, or what a replayed .rlog contains (record type 5). Nothing here is
 * ever sent to a robot; it only lets the UI show "commanded" next to the robot
 * feedback, live and in replay.
 */

import { CONTROL_STALE_MS } from "../config/constants";

export type CommandSource = "local" | "external" | "replay";

export interface CommandView {
  vx: number;
  vy: number;
  w: number;
  front: boolean;
  chip: boolean;
  charge: boolean;
  kickStrength: number;
  dribbler: boolean;
  dribblerSpeed: number;
  robotLockedToMove: boolean;
  feedbackPeriodMs: number;
  source: CommandSource;
  ageMs: number;
}

type StoredCommand = Omit<CommandView, "ageMs"> & { at: number };

interface RawSpeed {
  id?: number;
  vx?: number;
  vy?: number;
  w?: number;
  front?: boolean;
  chip?: boolean;
  charge?: boolean;
  kickStrength?: number;
  dribbler?: boolean;
  dribblerSpeed?: number;
  robotLockedToMove?: boolean;
  feedbackPeriodMs?: number;
}

const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

export class CommandLog {
  private byId = new Map<number, StoredCommand>();

  /** `obj` is a decoded ssl.WrapperMessage (toObject); non-command messages are ignored. */
  ingestWrapper(obj: { command?: { speed?: RawSpeed[] } }, now: number, source: CommandSource): void {
    for (const s of obj.command?.speed ?? []) {
      const id = num(s.id);
      if (!Number.isInteger(id) || id < 0) continue;
      this.byId.set(id, {
        vx: num(s.vx),
        vy: num(s.vy),
        w: num(s.w),
        front: !!s.front,
        chip: !!s.chip,
        charge: !!s.charge,
        kickStrength: num(s.kickStrength),
        dribbler: !!s.dribbler,
        dribblerSpeed: num(s.dribblerSpeed),
        robotLockedToMove: !!s.robotLockedToMove,
        feedbackPeriodMs: num(s.feedbackPeriodMs),
        source,
        at: now,
      });
    }
  }

  /**
   * Command in effect for `id` at `now`, or null when none arrived in the last
   * CONTROL_STALE_MS (the robot then stops on its own timeout as well).
   */
  get(id: number, now: number, staleMs = CONTROL_STALE_MS): CommandView | null {
    const c = this.byId.get(id);
    if (!c) return null;
    const ageMs = now - c.at;
    if (ageMs < 0 || ageMs > staleMs) return null;
    const { at: _at, ...rest } = c;
    return { ...rest, ageMs: Math.round(ageMs) };
  }

  clear(): void {
    this.byId.clear();
  }
}
