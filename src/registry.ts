/**
 * registry.ts
 * In-memory store of each robot's evolving state (latest snapshot + alerts +
 * freshness). Mirrors telemetry_monitor/telemetry/registry.py.
 * Online/offline is COMPUTED at read time from lastSeen, so a robot that stops
 * sending flips offline without needing a new packet.
 */

import { STALE_MS } from "./config";
import type { Alert, RobotSnapshot, RobotState } from "./types";

export interface RobotView extends RobotState {
  online: boolean;
  ageMs: number;
}

export class RobotRegistry {
  private byId = new Map<number, RobotState>();
  private counts = new Map<number, number>();

  ingest(snapshot: RobotSnapshot, alerts: Alert[], source?: string): void {
    this.byId.set(snapshot.robotId, {
      snapshot,
      alerts,
      lastSeen: performance.now(),
      source,
    });
    const id = snapshot.robotId;
    this.counts.set(id, (this.counts.get(id) ?? 0) + 1);
  }

  /** Enriched, id-sorted view with online flag computed from lastSeen. */
  view(staleMs: number = STALE_MS): RobotView[] {
    const now = performance.now();
    return [...this.byId.values()]
      .sort((a, b) => a.snapshot.robotId - b.snapshot.robotId)
      .map((state) => {
        const ageMs = now - state.lastSeen;
        return { ...state, ageMs, online: ageMs < staleMs };
      });
  }

  /** Forget one robot (e.g. a stale entry after a Raspberry swap). */
  forget(id: number): boolean {
    this.counts.delete(id);
    return this.byId.delete(id);
  }

  get size(): number {
    return this.byId.size;
  }

  clear(): void {
    this.byId.clear();
    this.counts.clear();
  }
}
