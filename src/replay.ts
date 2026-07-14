/**
 * replay.ts
 * Reads an .rlog file (see recorder.ts for the format) and plays it back into
 * the same registries the live pipeline feeds. On construction it does a fast
 * first pass to index every record (offset + ts_ns + type + size) so we can
 * seek by time and know the total duration; playback then reads records in
 * order and schedules them to fire at (originalTs - firstTs) / speed.
 *
 * "Playback" is intentionally decoded lazily on each tick — we don't hold every
 * packet's parsed proto in memory; we re-read the file each time. This keeps
 * memory flat regardless of recording size.
 */

import fs from "node:fs";
import type protobuf from "protobufjs";
import type { FieldRegistry } from "./field";
import type { GcRegistry } from "./gc";
import type { RobotRegistry } from "./registry";
import type { Alert } from "./types";
import { REC_TYPE } from "./recorder";
import { parseFeedback } from "./parser";
import { evaluateAlerts } from "./alerts";

const HEADER_LEN = 12 + 4;
const REPLAY_KEEPALIVE_MS = 250;
const PAUSED_VISION_FRAMES_PER_CAMERA = 3;

interface IndexEntry {
  offset: number;   // file byte offset of the record header
  tsNs: bigint;
  type: number;
  size: number;
}

export interface ReplayStatus {
  active: boolean;
  sourceId: string;
  name: string;
  totalMs: number;
  currentMs: number;
  playing: boolean;
  speed: number;
  totalPackets: number;
  playedPackets: number;
  goals: ReplayGoalMarker[];
}

export interface ReplayGoalMarker {
  ms: number;
  team: "blue" | "yellow";
  label: string;
}

/** Consumer sinks — the Collector wires its registries here so replay and live
    write into the same in-memory state and every UI page just works. */
export interface ReplaySinks {
  robots: RobotRegistry;
  field: FieldRegistry;
  gc: GcRegistry;
  Feedback: protobuf.Type;
  VisionWrapper: protobuf.Type;
  Referee: protobuf.Type;
  broadcast?: (type: number, payload: Buffer) => void;
  /** Clear the live registries when replay starts / stops so we don't mix state. */
  reset: () => void;
}

export class ReplayEngine {
  private readonly filePath: string;
  private readonly sinks: ReplaySinks;
  private readonly sourceId: string;
  private readonly name: string;

  private fd: number = -1;
  private index: IndexEntry[] = [];
  private firstTsNs: bigint = 0n;
  private lastTsNs: bigint = 0n;

  private cursor = 0;                 // next index entry to emit
  private playing = false;
  private speed = 1;

  /** Wall clock at play(): pkt at (tsNs - firstTsNs) fires at now + delta/speed */
  private wallStart = 0;              // Date.now() ms
  private replayStartMs = 0;          // current position (ms into recording) when play() was called
  private timer: NodeJS.Timeout | null = null;
  private keepaliveTimer: NodeJS.Timeout | null = null;
  private lastVisionPayloadsByCamera = new Map<number, Buffer[]>();
  private lastGeometryPayload: Buffer | null = null;
  private lastVisionFallbackPayload: Buffer | null = null;
  private lastRefereePayload: Buffer | null = null;
  private goalMarkers: ReplayGoalMarker[] = [];

  private playedPackets = 0;

  constructor(filePath: string, sourceId: string, name: string, sinks: ReplaySinks) {
    this.filePath = filePath;
    this.sourceId = sourceId;
    this.name = name;
    this.sinks = sinks;
  }

  /** First pass: open, verify header, index every record. */
  async open(): Promise<void> {
    const stat = fs.statSync(this.filePath);
    this.fd = fs.openSync(this.filePath, "r");
    const header = Buffer.alloc(HEADER_LEN);
    fs.readSync(this.fd, header, 0, HEADER_LEN, 0);
    if (header.subarray(0, 12).toString("utf8") !== "SSL_LOG_FILE") {
      throw new Error("not an SSL log file (bad magic)");
    }
    // version = header.readInt32BE(12);  // v1

    let offset = HEADER_LEN;
    const size = stat.size;
    const buf = Buffer.alloc(8 + 4 + 4);
    while (offset + buf.length <= size) {
      const n = fs.readSync(this.fd, buf, 0, buf.length, offset);
      if (n < buf.length) break;
      const tsNs = buf.readBigInt64BE(0);
      const type = buf.readInt32BE(8);
      const msgSize = buf.readInt32BE(12);
      if (msgSize < 0 || offset + buf.length + msgSize > size) break;
      this.index.push({ offset, tsNs, type, size: msgSize });
      offset += buf.length + msgSize;
    }
    if (this.index.length === 0) {
      throw new Error("empty log file");
    }
    this.firstTsNs = this.index[0].tsNs;
    this.lastTsNs = this.index[this.index.length - 1].tsNs;
    this.goalMarkers = this.collectGoalMarkers();
    this.sinks.reset();
    this.startKeepaliveBroadcast();
  }

  close(): void {
    this.stop();
    this.stopKeepaliveBroadcast();
    if (this.fd !== -1) {
      try { fs.closeSync(this.fd); } catch { /* ignore */ }
      this.fd = -1;
    }
  }

  totalMs(): number {
    return Number((this.lastTsNs - this.firstTsNs) / 1_000_000n);
  }
  currentMs(): number {
    if (this.playing) {
      return Math.min(this.totalMs(), this.replayStartMs + (Date.now() - this.wallStart) * this.speed);
    }
    // between plays: cursor points at next-to-emit; use its ts as current pos
    if (this.cursor >= this.index.length) return this.totalMs();
    return Number((this.index[this.cursor].tsNs - this.firstTsNs) / 1_000_000n);
  }

  play(): void {
    if (this.playing) return;
    // capture current pos BEFORE flipping playing=true, otherwise currentMs()
    // would compute (Date.now() - wallStart=0) * speed which is meaningless
    this.replayStartMs = this.currentMs();
    this.wallStart = Date.now();
    this.playing = true;
    this.tick();
  }
  pause(): void {
    if (!this.playing) return;
    // fix cursor to the current position so replayStartMs stays coherent
    this.replayStartMs = this.currentMs();
    this.playing = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }
  stop(): void {
    this.stopKeepaliveBroadcast();
    this.pause();
    this.cursor = 0;
    this.playedPackets = 0;
    this.clearPausedBroadcastPayloads();
    this.lastRefereePayload = null;
    this.sinks.reset();
  }
  seek(ms: number): void {
    const wasPlaying = this.playing;
    this.pause();
    const clamped = Math.max(0, Math.min(this.totalMs(), Math.round(ms)));
    // find first index >= clamped
    let lo = 0, hi = this.index.length;
    const targetNs = this.firstTsNs + BigInt(clamped) * 1_000_000n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.index[mid].tsNs < targetNs) lo = mid + 1; else hi = mid;
    }
    this.cursor = lo;
    this.replayStartMs = clamped;
    // wipe registries and re-run every packet up to the new cursor (so field /
    // scores are consistent with the seek position — cheap for small files)
    this.sinks.reset();
    this.clearPausedBroadcastPayloads();
    this.lastRefereePayload = null;
    for (let i = 0; i < this.cursor; i++) this.emitAt(i, /* countOnly */ true);
    if (wasPlaying) this.play();
  }
  setSpeed(speed: number): void {
    const s = Math.max(0.1, Math.min(8, speed));
    if (s === this.speed) return;
    if (this.playing) {
      // recompute anchors so wallStart's elapsed × new speed matches the current pos
      this.replayStartMs = this.currentMs();
      this.wallStart = Date.now();
    }
    this.speed = s;
  }

  status(): ReplayStatus {
    return {
      active: true,
      sourceId: this.sourceId,
      name: this.name,
      totalMs: this.totalMs(),
      currentMs: this.currentMs(),
      playing: this.playing,
      speed: this.speed,
      totalPackets: this.index.length,
      playedPackets: this.playedPackets,
      goals: this.goalMarkers,
    };
  }

  isPlaying(): boolean {
    return this.playing;
  }

  /** Emit every packet whose replay-time is <= now, then schedule next tick. */
  private tick(): void {
    if (!this.playing) return;
    const nowMs = this.currentMs();
    const total = this.totalMs();
    // fire everything up to nowMs
    while (this.cursor < this.index.length) {
      const posMs = Number((this.index[this.cursor].tsNs - this.firstTsNs) / 1_000_000n);
      if (posMs > nowMs) break;
      this.emitAt(this.cursor);
      this.cursor++;
    }
    if (this.cursor >= this.index.length) {
      // reached the end — auto-pause at the end (do not stop, so the UI keeps
      // showing the final frame; user can seek back or hit stop)
      this.pause();
      return;
    }
    if (nowMs >= total) { this.pause(); return; }
    // schedule next tick — either at the next packet's time or ~50ms poll
    const nextPosMs = Number((this.index[this.cursor].tsNs - this.firstTsNs) / 1_000_000n);
    const waitReplayMs = nextPosMs - nowMs;
    const waitWallMs = Math.max(1, Math.min(200, waitReplayMs / this.speed));
    this.timer = setTimeout(() => this.tick(), waitWallMs);
  }

  private startKeepaliveBroadcast(): void {
    if (this.keepaliveTimer) return;
    this.keepaliveTimer = setInterval(() => {
      if (!this.lastRefereePayload && !this.hasVisionBroadcastPayload()) return;
      for (const payload of this.pausedVisionPayloads()) {
        this.sinks.broadcast?.(REC_TYPE.vision, payload);
      }
      if (this.lastRefereePayload) this.sinks.broadcast?.(REC_TYPE.referee, this.lastRefereePayload);
    }, REPLAY_KEEPALIVE_MS);
  }

  private stopKeepaliveBroadcast(): void {
    if (!this.keepaliveTimer) return;
    clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = null;
  }

  private clearPausedBroadcastPayloads(): void {
    this.lastVisionPayloadsByCamera.clear();
    this.lastGeometryPayload = null;
    this.lastVisionFallbackPayload = null;
  }

  private hasVisionBroadcastPayload(): boolean {
    return !!this.lastGeometryPayload || this.lastVisionPayloadsByCamera.size > 0 || !!this.lastVisionFallbackPayload;
  }

  private pausedVisionPayloads(): Buffer[] {
    const out: Buffer[] = [];
    const seen = new Set<Buffer>();
    const add = (payload: Buffer | null) => {
      if (!payload || seen.has(payload)) return;
      seen.add(payload);
      out.push(payload);
    };
    add(this.lastGeometryPayload);
    for (const [, payloads] of [...this.lastVisionPayloadsByCamera.entries()].sort((a, b) => a[0] - b[0])) {
      for (const payload of payloads) add(payload);
    }
    if (!out.length) add(this.lastVisionFallbackPayload);
    return out;
  }

  private rememberVisionPayload(payload: Buffer, obj: Record<string, unknown>): void {
    if (obj.geometry) this.lastGeometryPayload = payload;
    const detection = obj.detection as { camera_id?: number } | undefined;
    if (typeof detection?.camera_id === "number") {
      const payloads = this.lastVisionPayloadsByCamera.get(detection.camera_id) ?? [];
      payloads.push(payload);
      if (payloads.length > PAUSED_VISION_FRAMES_PER_CAMERA) payloads.shift();
      this.lastVisionPayloadsByCamera.set(detection.camera_id, payloads);
    } else {
      this.lastVisionFallbackPayload = payload;
    }
  }

  private collectGoalMarkers(): ReplayGoalMarker[] {
    const markers: ReplayGoalMarker[] = [];
    const seen = new Set<string>();
    const previousScore: { blue: number | null; yellow: number | null } = { blue: null, yellow: null };
    for (const e of this.index) {
      if (e.type !== REC_TYPE.referee) continue;
      const payload = Buffer.alloc(e.size);
      fs.readSync(this.fd, payload, 0, e.size, e.offset + 8 + 4 + 4);
      try {
        const msg = this.sinks.Referee.decode(payload);
        const obj = this.sinks.Referee.toObject(msg, { defaults: true, enums: String, longs: Number }) as {
          blue?: { score?: number };
          yellow?: { score?: number };
          game_events?: Array<{
            id?: string;
            type?: string;
            goal?: { by_team?: string; kicking_team?: string };
          }>;
        };
        const ms = Number((e.tsNs - this.firstTsNs) / 1_000_000n);
        const explicitGoalTeams = new Set<"blue" | "yellow">();
        for (const event of obj.game_events ?? []) {
          if (event.type !== "GOAL") continue;
          const rawTeam = event.goal?.by_team ?? event.goal?.kicking_team;
          const team = rawTeam === "BLUE" ? "blue" : rawTeam === "YELLOW" ? "yellow" : null;
          if (!team) continue;
          explicitGoalTeams.add(team);
          const key = event.id || `${team}:${ms}`;
          if (seen.has(key)) continue;
          seen.add(key);
          markers.push({ ms, team, label: `${team} goal` });
        }
        for (const team of ["blue", "yellow"] as const) {
          const score = obj[team]?.score;
          const prevScore = previousScore[team];
          if (typeof score !== "number") continue;
          if (prevScore != null && score > prevScore && !explicitGoalTeams.has(team)) {
            const key = `score:${team}:${score}:${ms}`;
            if (!seen.has(key)) {
              seen.add(key);
              markers.push({ ms, team, label: `${team} goal (score change)` });
            }
          }
          previousScore[team] = score;
        }
      } catch {
        /* malformed referee packets are ignored during marker extraction */
      }
    }
    return markers.sort((a, b) => a.ms - b.ms);
  }

  private emitAt(i: number, countOnly = false): void {
    const e = this.index[i];
    const payload = Buffer.alloc(e.size);
    fs.readSync(this.fd, payload, 0, e.size, e.offset + 8 + 4 + 4);
    try {
      switch (e.type) {
        case REC_TYPE.vision: {
          const msg = this.sinks.VisionWrapper.decode(payload);
          const obj = this.sinks.VisionWrapper.toObject(msg, { defaults: true }) as Record<string, unknown>;
          const replayMs = Number((e.tsNs - this.firstTsNs) / 1_000_000n);
          this.sinks.field.ingest(obj, replayMs);
          this.rememberVisionPayload(payload, obj);
          if (!countOnly) {
            this.sinks.broadcast?.(e.type, payload);
          }
          break;
        }
        case REC_TYPE.referee: {
          const msg = this.sinks.Referee.decode(payload);
          const obj = this.sinks.Referee.toObject(msg, { defaults: true, enums: String });
          this.sinks.gc.ingest(obj);
          this.lastRefereePayload = payload;
          if (!countOnly) {
            this.sinks.broadcast?.(e.type, payload);
          }
          break;
        }
        case REC_TYPE.feedback: {
          const snap = parseFeedback(this.sinks.Feedback, payload);
          const alerts: Alert[] = evaluateAlerts(snap);
          this.sinks.robots.ingest(snap, alerts);
          break;
        }
        default:
          /* unknown record type — skip */
      }
    } catch { /* per-record decode failures are non-fatal */ }
    if (!countOnly) this.playedPackets++;
  }
}
