/**
 * registry.ts
 * In-memory store of each robot's evolving state (latest snapshot + alerts +
 * freshness). Mirrors telemetry_monitor/telemetry/registry.py.
 * Online/offline is COMPUTED at read time from lastSeen, so a robot that stops
 * sending flips offline without needing a new packet.
 *
 * Time base: live callers use performance.now(); replay passes the log time
 * (ms into the recording) for both ingest and view, so ages and online/offline
 * follow the recording, not the wall clock (seek, 0.25×, 8× all stay correct).
 *
 * Besides the latest state, every ingested packet goes into a small per-robot
 * ring of samples with a global sequence number. The SSE stream sends each
 * client the samples it has not seen yet, so browser charts get every feedback
 * packet (100 Hz) instead of one per 10 Hz push.
 */

import { STALE_MS } from "../config/constants";
import type { CommandView } from "./commandLog";
import type { Alert, RobotSnapshot, RobotState } from "./types";

export interface RobotView extends RobotState {
  online: boolean;
  ageMs: number;
  command?: CommandView | null;
}

export interface RobotSample {
  seq: number;
  /** Sample time: epoch ms live, ms into the recording in replay. */
  t: number;
  snapshot: RobotSnapshot;
  /** PC command in effect when this feedback arrived (null = none / stale). */
  command: CommandView | null;
}

export interface IngestOptions {
  source?: string;
  /** Freshness clock (performance.now() live, replay ms in replay). */
  now?: number;
  /** Sample timestamp (Date.now() live, replay ms in replay). */
  t?: number;
  command?: CommandView | null;
}

/** ~4 s at 100 Hz; enough for one 10 Hz push even at 8× replay. */
export const SAMPLE_RING = 400;

export class RobotRegistry {
  private byId = new Map<number, RobotState>();
  private counts = new Map<number, number>();
  private rings = new Map<number, RobotSample[]>();
  private seq = 0;

  ingest(snapshot: RobotSnapshot, alerts: Alert[], opts: IngestOptions = {}): void {
    const now = opts.now ?? performance.now();
    this.byId.set(snapshot.robotId, {
      snapshot,
      alerts,
      lastSeen: now,
      source: opts.source,
    });
    const id = snapshot.robotId;
    this.counts.set(id, (this.counts.get(id) ?? 0) + 1);
    const ring = this.rings.get(id) ?? [];
    ring.push({ seq: ++this.seq, t: opts.t ?? Date.now(), snapshot, command: opts.command ?? null });
    if (ring.length > SAMPLE_RING) ring.splice(0, ring.length - SAMPLE_RING);
    this.rings.set(id, ring);
  }

  /** Enriched, id-sorted view with online flag computed from lastSeen. */
  view(staleMs: number = STALE_MS, now: number = performance.now()): RobotView[] {
    return [...this.byId.values()]
      .sort((a, b) => a.snapshot.robotId - b.snapshot.robotId)
      .map((state) => {
        const ageMs = Math.max(0, now - state.lastSeen);
        return { ...state, ageMs, online: ageMs < staleMs };
      });
  }

  /** Highest sequence number handed out so far. */
  get latestSeq(): number {
    return this.seq;
  }

  /**
   * Samples newer than `afterSeq`, oldest first. At most `maxPerRobot` per robot
   * (evenly thinned, always keeping the newest) so a backlog after a seek or a
   * fast replay cannot produce a huge SSE frame.
   */
  samplesSince(afterSeq: number, maxPerRobot = 100): RobotSample[] {
    const out: RobotSample[] = [];
    for (const ring of this.rings.values()) {
      let i = ring.length;
      while (i > 0 && ring[i - 1].seq > afterSeq) i--;
      const fresh = ring.slice(i);
      if (fresh.length <= maxPerRobot) {
        out.push(...fresh);
      } else {
        const step = fresh.length / maxPerRobot;
        for (let k = maxPerRobot - 1; k >= 0; k--) out.push(fresh[fresh.length - 1 - Math.floor(k * step)]);
      }
    }
    return out.sort((a, b) => a.seq - b.seq);
  }

  /** Forget one robot (e.g. a stale entry after a Raspberry swap). */
  forget(id: number): boolean {
    this.counts.delete(id);
    this.rings.delete(id);
    return this.byId.delete(id);
  }

  get size(): number {
    return this.byId.size;
  }

  clear(): void {
    this.byId.clear();
    this.counts.clear();
    this.rings.clear();
  }
}
