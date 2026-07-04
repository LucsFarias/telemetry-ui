/**
 * recorder.ts
 * Writes an ssl-go-tools compatible log file that mixes SSL vision + referee
 * packets with our custom robot Feedback stream. Sourced by Collector taps
 * so every packet we ingest also gets appended to the current file (when a
 * recording is running).
 *
 * File format (identical to https://github.com/RoboCup-SSL/ssl-go-tools
 * `pkg/ssl_logfile/ssl_logfile.go`, big-endian):
 *
 *   Header:
 *     char[12]  "SSL_LOG_FILE"
 *     int32     version = 1
 *
 *   Record (repeated):
 *     int64     timestamp_ns (unix nanoseconds when the packet was seen)
 *     int32     type
 *                 1 = SSL vision (SSL_WrapperPacket)
 *                 2 = SSL referee (Referee)
 *                 4 = robot Feedback  ← telemetry-ui extension; ssl-go-tools
 *                                       will skip this record type
 *     int32     message_size
 *     byte[]    payload (opaque protobuf bytes)
 *
 * Recordings live in `logs/`, one file per session named
 * `<start-iso>_<name>.rlog`. Files rotate on stop().
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const LOGS_DIR = path.resolve(here, "../logs");

export const REC_TYPE = {
  vision: 1,
  referee: 2,
  feedback: 4,
} as const;
export type RecType = (typeof REC_TYPE)[keyof typeof REC_TYPE];

const HEADER_MAGIC = Buffer.from("SSL_LOG_FILE", "utf8"); // 12 bytes
const HEADER_VERSION = 1;

export interface RecorderStatus {
  recording: boolean;
  id: string | null;      // filename base (without .rlog)
  name: string;
  path: string | null;
  startedAt: number;      // unix ms
  durationMs: number;
  bytes: number;
  packets: { vision: number; referee: number; feedback: number };
}

export class Recorder {
  private fd: number | null = null;
  private id: string | null = null;
  private name = "";
  private filePath: string | null = null;
  private startedAt = 0;
  private baseDurationMs = 0;
  private bytes = 0;
  private counts = { vision: 0, referee: 0, feedback: 0 };

  isRecording(): boolean {
    return this.fd !== null;
  }

  start(name?: string): RecorderStatus {
    if (this.fd !== null) return this.status();
    fs.mkdirSync(LOGS_DIR, { recursive: true });

    this.startedAt = Date.now();
    this.baseDurationMs = 0;
    const iso = new Date(this.startedAt).toISOString().replace(/[:.]/g, "-");
    const safeName = safeLogName(name);
    this.id = `${iso}_${safeName}`;
    this.name = name || "session";
    this.filePath = path.join(LOGS_DIR, `${this.id}.rlog`);
    this.bytes = 0;
    this.counts = { vision: 0, referee: 0, feedback: 0 };

    this.fd = fs.openSync(this.filePath, "w");
    const header = Buffer.alloc(12 + 4);
    HEADER_MAGIC.copy(header, 0);
    header.writeInt32BE(HEADER_VERSION, 12);
    fs.writeSync(this.fd, header, 0, header.length);
    this.bytes += header.length;

    console.log(`recording started -> ${this.filePath}`);
    return this.status();
  }

  resume(id: string): RecorderStatus {
    if (this.fd !== null) return this.status();
    const p = logPath(id);
    if (!p) throw new Error("log not found");
    const st = fs.statSync(p);
    const meta = scanLogMeta(p, st.size);

    this.id = id;
    this.name = listLogs().find((f) => f.id === id)?.name ?? id;
    this.filePath = p;
    this.startedAt = Date.now();
    this.baseDurationMs = meta.durationMs;
    this.bytes = st.size;
    this.counts = {
      vision: meta.packets.vision,
      referee: meta.packets.referee,
      feedback: meta.packets.feedback,
    };
    this.fd = fs.openSync(this.filePath, "a");

    console.log(`recording resumed -> ${this.filePath}`);
    return this.status();
  }

  stop(): RecorderStatus {
    const s = this.status();
    if (this.fd !== null) {
      try { fs.closeSync(this.fd); } catch { /* ignore */ }
      console.log(`recording stopped: ${s.durationMs}ms ${s.bytes}B  vision=${s.packets.vision} ref=${s.packets.referee} fb=${s.packets.feedback}`);
    }
    this.fd = null;
    this.id = null;
    this.filePath = null;
    this.baseDurationMs = 0;
    return { ...s, recording: false };
  }

  /** Append one packet — no-op unless a recording is active. */
  append(type: RecType, payload: Buffer): void {
    if (this.fd === null) return;
    const header = Buffer.alloc(8 + 4 + 4);
    // wall-clock nanoseconds. Date.now() is millisecond-resolution but stable
    // across packets; sub-ms precision isn't needed for replay (our smallest
    // gap between packets is ~12 ms). Using process.hrtime here mixes two
    // uncorrelated clocks and produces non-monotonic ns timestamps, which
    // breaks replay ordering.
    const ns = BigInt(Date.now()) * 1_000_000n;
    header.writeBigInt64BE(ns, 0);
    header.writeInt32BE(type, 8);
    header.writeInt32BE(payload.length, 12);
    try {
      fs.writeSync(this.fd, header, 0, header.length);
      fs.writeSync(this.fd, payload, 0, payload.length);
    } catch (e) {
      console.error("recorder write error:", (e as Error).message);
      this.stop();
      return;
    }
    this.bytes += header.length + payload.length;
    if (type === REC_TYPE.vision) this.counts.vision++;
    else if (type === REC_TYPE.referee) this.counts.referee++;
    else if (type === REC_TYPE.feedback) this.counts.feedback++;
  }

  status(): RecorderStatus {
    return {
      recording: this.fd !== null,
      id: this.id,
      name: this.name,
      path: this.filePath,
      startedAt: this.startedAt,
      durationMs: this.startedAt ? this.baseDurationMs + Date.now() - this.startedAt : this.baseDurationMs,
      bytes: this.bytes,
      packets: { ...this.counts },
    };
  }
}

export interface LogFileInfo {
  id: string;        // filename without .rlog
  name: string;
  path: string;
  bytes: number;
  createdAt: number; // unix ms
  durationMs: number;
  packets: { vision: number; referee: number; feedback: number; other: number };
}

/**
 * Cheap header-only scan of an .rlog to compute duration + per-type packet
 * counts. Only reads 16-byte record headers, seeking past the payload each
 * time, so it stays fast even on multi-MB files.
 */
function scanLogMeta(p: string, totalBytes: number): { durationMs: number; packets: LogFileInfo["packets"] } {
  const packets = { vision: 0, referee: 0, feedback: 0, other: 0 };
  const empty = { durationMs: 0, packets };
  let fd = -1;
  try {
    fd = fs.openSync(p, "r");
    const header = Buffer.alloc(16); // magic + version
    if (fs.readSync(fd, header, 0, 16, 0) < 16) return empty;
    if (header.subarray(0, 12).toString("utf8") !== "SSL_LOG_FILE") return empty;

    let off = 16;
    const recHead = Buffer.alloc(16);
    let firstTs: bigint | null = null;
    let lastTs: bigint = 0n;
    while (off + 16 <= totalBytes) {
      const n = fs.readSync(fd, recHead, 0, 16, off);
      if (n < 16) break;
      const ts = recHead.readBigInt64BE(0);
      const type = recHead.readInt32BE(8);
      const size = recHead.readInt32BE(12);
      if (size < 0 || off + 16 + size > totalBytes) break;
      if (firstTs === null) firstTs = ts;
      lastTs = ts;
      if (type === REC_TYPE.vision) packets.vision++;
      else if (type === REC_TYPE.referee) packets.referee++;
      else if (type === REC_TYPE.feedback) packets.feedback++;
      else packets.other++;
      off += 16 + size;
    }
    const durationMs = firstTs === null ? 0 : Number((lastTs - firstTs) / 1_000_000n);
    return { durationMs, packets };
  } catch {
    return empty;
  } finally {
    if (fd !== -1) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}

/** Lists everything currently in the logs directory (best-effort). */
export function listLogs(): LogFileInfo[] {
  try {
    if (!fs.existsSync(LOGS_DIR)) return [];
    const entries = fs.readdirSync(LOGS_DIR);
    const out: LogFileInfo[] = [];
    for (const f of entries) {
      if (!f.endsWith(".rlog")) continue;
      const p = path.join(LOGS_DIR, f);
      const st = fs.statSync(p);
      const id = f.replace(/\.rlog$/, "");
      // pull name back out (part after the timestamp we wrote at start)
      const m = id.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d+Z)?)_(.+)$/);
      const name = m ? m[2] : id;
      const meta = scanLogMeta(p, st.size);
      out.push({
        id,
        name,
        path: p,
        bytes: st.size,
        createdAt: st.birthtime ? st.birthtime.getTime() : st.mtime.getTime(),
        durationMs: meta.durationMs,
        packets: meta.packets,
      });
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return out;
  } catch (e) {
    console.error("listLogs error:", (e as Error).message);
    return [];
  }
}

export function logPath(id: string): string | null {
  const safe = id.replace(/[^A-Za-z0-9_.-]/g, "");
  if (safe !== id) return null;
  const p = path.join(LOGS_DIR, `${id}.rlog`);
  return fs.existsSync(p) ? p : null;
}

export function safeLogName(name?: string): string {
  return (name || "session").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 40) || "session";
}

export function renameLog(id: string, name?: string): LogFileInfo {
  const p = logPath(id);
  if (!p) throw new Error("log not found");

  const m = id.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d+Z)?)_(.+)$/);
  const prefix = m ? m[1] : id;
  const nextId = `${prefix}_${safeLogName(name)}`;
  const nextPath = path.join(LOGS_DIR, `${nextId}.rlog`);

  if (nextPath !== p) {
    if (fs.existsSync(nextPath)) throw new Error("log name already exists");
    fs.renameSync(p, nextPath);
  }

  const updated = listLogs().find((f) => f.id === nextId);
  if (!updated) throw new Error("renamed log not found");
  return updated;
}

export function deleteLog(id: string): boolean {
  const p = logPath(id);
  if (!p) return false;
  try {
    fs.unlinkSync(p);
    return true;
  } catch {
    return false;
  }
}
