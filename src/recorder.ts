/**
 * recorder.ts
 * Writes a telemetry-ui recording that mixes SSL vision + referee packets with
 * our custom robot Feedback and outbound Command streams. Sourced by Collector taps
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
 *                 1 = SSL vision (SSL_WrapperPacket)  ← local .rlog type
 *                 2 = SSL referee (Referee)           ← local .rlog type
 *                 4 = robot Feedback  ← telemetry-ui extension; ssl-go-tools
 *                 5 = robot Command   ← telemetry-ui extension; ssl-go-tools
 *                                       does not understand these types
 *     int32     message_size
 *     byte[]    payload (opaque protobuf bytes)
 *
 * Recordings live in `logs/recordings/`, one file per session named
 * `<start-iso>_<name>.rlog`. Use exportLogForSslLogTools() to generate a
 * LogPlayer-compatible `.log.gz` with official message types and no feedback.
 */

import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import type { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { createGzip, gunzipSync } from "node:zlib";
import { loadRefereeType } from "./gcProto";
import { loadFeedbackType, loadWrapperMessageType } from "./proto";
import { loadVisionWrapperType } from "./visionProto";

const here = path.dirname(fileURLToPath(import.meta.url));
const configuredLogsDir = process.env.TELEMETRY_LOGS_DIR?.trim();
export const LOGS_DIR = configuredLogsDir ? path.resolve(configuredLogsDir) : path.resolve(here, "../logs");
export const RECORDINGS_LOGS_DIR = path.join(LOGS_DIR, "recordings");
export const TRIMMED_LOGS_DIR = path.join(LOGS_DIR, "trimmed");
export const BACKUP_LOGS_DIR = path.join(LOGS_DIR, "backups");
export const SSL_LOGTOOLS_DIR = path.join(LOGS_DIR, "ssl-logtools");
export const CSV_LOGS_DIR = path.join(LOGS_DIR, "csv");

export const REC_TYPE = {
  vision: 1,
  referee: 2,
  feedback: 4,
  command: 5,
} as const;
export type RecType = (typeof REC_TYPE)[keyof typeof REC_TYPE];

const SSL_LOGTOOLS_TYPE = {
  referee: 3,
  vision2014: 4,
} as const;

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
  packets: LogPackets;
}

export interface LogPackets {
  vision: number;
  referee: number;
  feedback: number;
  command: number;
  other: number;
}

const emptyPackets = (): LogPackets => ({ vision: 0, referee: 0, feedback: 0, command: 0, other: 0 });

export class Recorder {
  private fd: number | null = null;
  private id: string | null = null;
  private name = "";
  private filePath: string | null = null;
  private startedAt = 0;
  private baseDurationMs = 0;
  private bytes = 0;
  private counts: LogPackets = emptyPackets();

  isRecording(): boolean {
    return this.fd !== null;
  }

  start(name?: string): RecorderStatus {
    if (this.fd !== null) return this.status();
    ensureRecordingsDir();

    this.startedAt = Date.now();
    this.baseDurationMs = 0;
    const iso = new Date(this.startedAt).toISOString().replace(/[:.]/g, "-");
    const safeName = safeLogName(name);
    this.id = `${iso}_${safeName}`;
    this.name = name || "session";
    this.filePath = rootLogPath(this.id);
    this.bytes = 0;
    this.counts = emptyPackets();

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
      command: meta.packets.command,
      other: meta.packets.other,
    };
    this.fd = fs.openSync(this.filePath, "a");

    console.log(`recording resumed -> ${this.filePath}`);
    return this.status();
  }

  stop(): RecorderStatus {
    const s = this.status();
    if (this.fd !== null) {
      try { fs.closeSync(this.fd); } catch { /* ignore */ }
      console.log(`recording stopped: ${s.durationMs}ms ${s.bytes}B  vision=${s.packets.vision} ref=${s.packets.referee} fb=${s.packets.feedback} cmd=${s.packets.command}`);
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
    else if (type === REC_TYPE.command) this.counts.command++;
    else this.counts.other++;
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
  isTrimmed: boolean;
  hasBackup: boolean;
  backupBytes?: number;
  hasSslLog: boolean;
  sslLogBytes?: number;
  hasCsv: boolean;
  csvBytes?: number;
  durationMs?: number;
  packets?: LogPackets;
}

/**
 * Cheap header-only scan of an .rlog to compute duration + per-type packet
 * counts. Only reads 16-byte record headers, seeking past the payload each
 * time, so it stays fast even on multi-MB files.
 */
function scanLogMeta(p: string, totalBytes: number): { durationMs: number; packets: LogPackets } {
  const packets = emptyPackets();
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
      else if (type === REC_TYPE.command) packets.command++;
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
    const legacyEntries = fs.readdirSync(LOGS_DIR);
    const recordingEntries = fs.existsSync(RECORDINGS_LOGS_DIR) ? fs.readdirSync(RECORDINGS_LOGS_DIR) : [];
    const trimmedEntries = fs.existsSync(TRIMMED_LOGS_DIR) ? fs.readdirSync(TRIMMED_LOGS_DIR) : [];
    const backupEntries = fs.existsSync(BACKUP_LOGS_DIR) ? fs.readdirSync(BACKUP_LOGS_DIR) : [];
    const sslEntries = fs.existsSync(SSL_LOGTOOLS_DIR) ? fs.readdirSync(SSL_LOGTOOLS_DIR) : [];
    const csvEntries = fs.existsSync(CSV_LOGS_DIR) ? fs.readdirSync(CSV_LOGS_DIR) : [];
    const rootIds = new Set(
      [...recordingEntries, ...legacyEntries]
        .filter((f) => f.endsWith(".rlog"))
        .map((f) => f.replace(/\.rlog$/, "")),
    );
    const trimmedIds = new Set(trimmedEntries.filter((f) => f.endsWith(".rlog")).map((f) => f.replace(/\.rlog$/, "")));
    const backupIds = new Set(backupEntries.filter((f) => f.endsWith(".rlog")).map((f) => f.replace(/\.rlog$/, "")));
    const sslIds = new Set(sslEntries.filter((f) => f.endsWith(".log.gz")).map((f) => f.replace(/\.log\.gz$/, "")));
    const csvIds = new Set(csvEntries.filter((f) => f.endsWith(".csv")).map((f) => f.replace(/\.csv$/, "")));
    const canonicalIds = new Set<string>();
    for (const ids of [rootIds, trimmedIds, backupIds, sslIds, csvIds]) {
      for (const id of ids) canonicalIds.add(legacyTrimmedOriginalId(id) ?? id);
    }
    const out: LogFileInfo[] = [];
    const fileStartedAt = (stat: fs.Stats): number =>
      stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
    const startedAtFromId = (id: string): number | null => {
      const m = id.match(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d+))?Z_/);
      if (!m) return null;
      const [, date, hh, mm, ss, ms] = m;
      const iso = ms
        ? `${date}T${hh}:${mm}:${ss}.${ms.padEnd(3, "0").slice(0, 3)}Z`
        : `${date}T${hh}:${mm}:${ss}Z`;
      const parsed = Date.parse(iso);
      return Number.isFinite(parsed) ? parsed : null;
    };
    const addEntry = (id: string) => {
      const legacyTrimmedId = [...rootIds].find((rootId) => legacyTrimmedOriginalId(rootId) === id);
      const p =
        fs.existsSync(trimmedLogPath(id)) ? trimmedLogPath(id) :
        existingRootLogPath(legacyTrimmedId ?? id) ??
        existingRootLogPath(id) ??
        (fs.existsSync(backupLogPath(id)) ? backupLogPath(id) : null);
      if (!p) return;

      const st = fs.statSync(p);
      const legacyOriginalId = legacyTrimmedOriginalId(legacyTrimmedId ?? id);
      const canonicalId = legacyOriginalId ?? id;
      const legacyOriginalPath = legacyOriginalId ? existingRootLogPath(legacyOriginalId) : null;
      const hasLegacyOriginal = !!legacyOriginalPath && fs.existsSync(legacyOriginalPath);
      const backupPath = backupLogPath(canonicalId);
      const oldInlineBackupPath =
        existingOldInlineBackupPath(canonicalId) ?? oldInlineBackupPathForLogPath(rootLogPath(canonicalId));
      const hasBackupPath = fs.existsSync(backupPath);
      const hasOldInlineBackup = fs.existsSync(oldInlineBackupPath);
      let originalPath = p;
      if (hasLegacyOriginal && legacyOriginalPath) originalPath = legacyOriginalPath;
      if (hasOldInlineBackup) originalPath = oldInlineBackupPath;
      if (hasBackupPath) originalPath = backupPath;
      const originalStat = fs.statSync(originalPath);
      const sslPath = sslLogPath(canonicalId);
      const csvPath = csvLogPath(canonicalId);
      const isCurrentBackup = p === backupPath && !existingRootLogPath(canonicalId) && !fs.existsSync(trimmedLogPath(canonicalId));
      const hasBackup = !isCurrentBackup && (hasBackupPath || hasOldInlineBackup || hasLegacyOriginal);
      let backupBytes: number | undefined;
      if (hasLegacyOriginal && legacyOriginalPath) backupBytes = fs.statSync(legacyOriginalPath).size;
      if (hasOldInlineBackup) backupBytes = fs.statSync(oldInlineBackupPath).size;
      if (hasBackupPath) backupBytes = fs.statSync(backupPath).size;
      const hasSslLog = fs.existsSync(sslPath);
      const hasCsv = fs.existsSync(csvPath);
      const isTrimmed = p === trimmedLogPath(canonicalId) || !!legacyTrimmedId;
      const meta = scanLogMeta(p, st.size);
      const m = canonicalId.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d+Z)?)_(.+)$/);
      let name = m ? m[2] : canonicalId;
      if (hasLegacyOriginal) name = name.replace(/_trimmed(?:_\d+)?$/, "");
      out.push({
        id: canonicalId,
        name,
        path: p,
        bytes: st.size,
        createdAt: startedAtFromId(canonicalId) ?? (hasBackup ? originalStat.mtime.getTime() : fileStartedAt(st)),
        isTrimmed,
        hasBackup,
        backupBytes: hasBackup ? backupBytes : undefined,
        hasSslLog,
        sslLogBytes: hasSslLog ? fs.statSync(sslPath).size : undefined,
        hasCsv,
        csvBytes: hasCsv ? fs.statSync(csvPath).size : undefined,
        durationMs: meta.durationMs,
        packets: meta.packets,
      });
    };
    for (const id of canonicalIds) addEntry(id);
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
  const trimmed = trimmedLogPath(id);
  if (fs.existsSync(trimmed)) return trimmed;
  const p = existingRootLogPath(id);
  if (p) return p;
  const backup = backupLogPath(id);
  return fs.existsSync(backup) ? backup : null;
}

function rootLogPath(id: string): string {
  return path.join(RECORDINGS_LOGS_DIR, `${id}.rlog`);
}

function legacyRootLogPath(id: string): string {
  return path.join(LOGS_DIR, `${id}.rlog`);
}

function existingRootLogPath(id: string): string | null {
  const p = rootLogPath(id);
  if (fs.existsSync(p)) return p;
  const legacy = legacyRootLogPath(id);
  return fs.existsSync(legacy) ? legacy : null;
}

function trimmedLogPath(id: string): string {
  return path.join(TRIMMED_LOGS_DIR, `${id}.rlog`);
}

function backupLogPath(id: string): string {
  return path.join(BACKUP_LOGS_DIR, `${id}.rlog`);
}

function sslLogPath(id: string): string {
  return path.join(SSL_LOGTOOLS_DIR, `${id}.log.gz`);
}

function csvLogPath(id: string): string {
  return path.join(CSV_LOGS_DIR, `${id}.csv`);
}

export function exportedSslLogPath(id: string): string | null {
  const safe = id.replace(/[^A-Za-z0-9_.-]/g, "");
  if (safe !== id) return null;
  const p = sslLogPath(id);
  return fs.existsSync(p) ? p : null;
}

export function exportedCsvLogPath(id: string): string | null {
  const safe = id.replace(/[^A-Za-z0-9_.-]/g, "");
  if (safe !== id) return null;
  const p = csvLogPath(id);
  return fs.existsSync(p) ? p : null;
}

function oldInlineBackupPathForLogPath(p: string): string {
  return `${p}.backup`;
}

function existingOldInlineBackupPath(id: string): string | null {
  for (const p of [rootLogPath(id), legacyRootLogPath(id)]) {
    const backup = oldInlineBackupPathForLogPath(p);
    if (fs.existsSync(backup)) return backup;
  }
  return null;
}

function ensureRecordingsDir(): void {
  fs.mkdirSync(RECORDINGS_LOGS_DIR, { recursive: true });
}

function ensureTrimDirs(): void {
  fs.mkdirSync(TRIMMED_LOGS_DIR, { recursive: true });
  fs.mkdirSync(BACKUP_LOGS_DIR, { recursive: true });
}

function ensureSslLogToolsDir(): void {
  fs.mkdirSync(SSL_LOGTOOLS_DIR, { recursive: true });
}

function ensureCsvDir(): void {
  fs.mkdirSync(CSV_LOGS_DIR, { recursive: true });
}

function uniqueRootLogPath(id: string): { id: string; p: string } {
  let nextId = id;
  let p = rootLogPath(nextId);
  let i = 2;
  while (
    existingRootLogPath(nextId) ||
    fs.existsSync(trimmedLogPath(nextId)) ||
    fs.existsSync(backupLogPath(nextId)) ||
    fs.existsSync(sslLogPath(nextId))
  ) {
    nextId = `${id}_${i++}`;
    p = rootLogPath(nextId);
  }
  return { id: nextId, p };
}

function legacyTrimmedOriginalId(id: string): string | null {
  const m = id.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d+Z)?)_(.+)_trimmed(?:_\d+)?$/);
  return m ? `${m[1]}_${m[2]}` : null;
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
  if (nextId === id) return listLogs().find((f) => f.id === id) ?? (() => { throw new Error("log not found"); })();

  ensureTrimDirs();
  ensureRecordingsDir();
  const legacyOriginalId = legacyTrimmedOriginalId(id);
  const existingRoot = existingRootLogPath(id);
  const existingInlineBackup = existingOldInlineBackupPath(id);
  if (existingRootLogPath(nextId)) throw new Error("log name already exists");
  const paths = [
    { from: trimmedLogPath(id), to: trimmedLogPath(nextId) },
    { from: backupLogPath(id), to: backupLogPath(nextId) },
    { from: sslLogPath(id), to: sslLogPath(nextId) },
    { from: csvLogPath(id), to: csvLogPath(nextId) },
    { from: existingInlineBackup ?? oldInlineBackupPathForLogPath(rootLogPath(id)), to: backupLogPath(nextId) },
  ];
  if (legacyOriginalId) {
    const legacyOriginalPath = existingRootLogPath(legacyOriginalId);
    paths.push(
      { from: existingRoot ?? rootLogPath(id), to: trimmedLogPath(nextId) },
      { from: legacyOriginalPath ?? rootLogPath(legacyOriginalId), to: backupLogPath(nextId) },
    );
  } else {
    paths.push({ from: existingRoot ?? rootLogPath(id), to: rootLogPath(nextId) });
  }

  for (const item of paths) {
    if (fs.existsSync(item.from) && fs.existsSync(item.to)) throw new Error("log name already exists");
  }
  for (const item of paths) {
    if (fs.existsSync(item.from)) fs.renameSync(item.from, item.to);
  }

  const updated = listLogs().find((f) => f.id === nextId);
  if (!updated) throw new Error("renamed log not found");
  return updated;
}

interface ActiveInterval {
  start: bigint;
  end: bigint;
}

interface RefereeTrimState {
  previousScore: { blue: number | null; yellow: number | null };
  seenEvents: Set<string>;
}

function readLogHeader(fd: number): boolean {
  const header = Buffer.alloc(16);
  if (fs.readSync(fd, header, 0, 16, 0) < 16) return false;
  return header.subarray(0, 12).toString("utf8") === "SSL_LOG_FILE";
}

function appendInterval(intervals: ActiveInterval[], start: bigint, end: bigint): void {
  if (end <= start) return;
  const last = intervals[intervals.length - 1];
  if (last && start <= last.end) {
    if (end > last.end) last.end = end;
    return;
  }
  intervals.push({ start, end });
}

function refereeTrimKeepReason(
  Referee: ReturnType<typeof loadRefereeType>,
  payload: Buffer,
  state: RefereeTrimState,
): boolean {
  const msg = Referee.decode(payload);
  const obj = Referee.toObject(msg, { enums: String, longs: Number }) as {
    blue?: { score?: number };
    yellow?: { score?: number };
    game_events?: Array<{ id?: string; type?: string }>;
  };

  let keep = false;
  for (const team of ["blue", "yellow"] as const) {
    const score = obj[team]?.score;
    const prev = state.previousScore[team];
    if (typeof score === "number") {
      if (prev != null && score > prev) keep = true;
      state.previousScore[team] = score;
    }
  }

  for (const event of obj.game_events ?? []) {
    const key = event.id || `${event.type ?? "event"}:${JSON.stringify(event)}`;
    if (!state.seenEvents.has(key)) {
      state.seenEvents.add(key);
      keep = true;
    }
  }

  return keep;
}

function gameProgressIntervals(p: string, totalBytes: number): ActiveInterval[] {
  const Referee = loadRefereeType();
  const intervals: ActiveInterval[] = [];
  let fd = -1;
  try {
    fd = fs.openSync(p, "r");
    if (!readLogHeader(fd)) return intervals;

    let off = 16;
    const recHead = Buffer.alloc(16);
    let prev: { ts: bigint; stage: string; stageTimeLeft: number } | null = null;
    while (off + 16 <= totalBytes) {
      const n = fs.readSync(fd, recHead, 0, 16, off);
      if (n < 16) break;
      const ts = recHead.readBigInt64BE(0);
      const type = recHead.readInt32BE(8);
      const size = recHead.readInt32BE(12);
      const payloadOff = off + 16;
      if (size < 0 || payloadOff + size > totalBytes) break;

      if (type === REC_TYPE.referee) {
        const payload = Buffer.alloc(size);
        fs.readSync(fd, payload, 0, size, payloadOff);
        const msg = Referee.decode(payload);
        const obj = Referee.toObject(msg, { enums: String, longs: Number }) as {
          stage?: string;
          stage_time_left?: number;
        };
        if (typeof obj.stage_time_left === "number") {
          const current = { ts, stage: obj.stage ?? "", stageTimeLeft: obj.stage_time_left };
          if (
            prev &&
            prev.stage === current.stage &&
            prev.stageTimeLeft - current.stageTimeLeft > 1000
          ) {
            appendInterval(intervals, prev.ts, current.ts);
          }
          prev = current;
        }
      }

      off = payloadOff + size;
    }
  } finally {
    if (fd !== -1) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
  return intervals;
}

export function trimLogToGameProgress(id: string): LogFileInfo {
  const p = logPath(id);
  if (!p) throw new Error("log not found");
  ensureTrimDirs();
  const backupPath = backupLogPath(id);
  const trimmedPath = trimmedLogPath(id);
  const rootPath = existingRootLogPath(id) ?? rootLogPath(id);
  const oldInlineBackupPath = oldInlineBackupPathForLogPath(rootPath);
  let sourcePath = fs.existsSync(backupPath)
    ? backupPath
    : fs.existsSync(oldInlineBackupPath)
      ? oldInlineBackupPath
      : p;
  let sourceStat = fs.statSync(sourcePath);
  const intervals = gameProgressIntervals(sourcePath, sourceStat.size);
  if (!intervals.length) throw new Error("no Game Controller time-progress intervals found");

  const tempPath = `${trimmedPath}.tmp-${process.pid}-${Date.now()}`;
  let inFd = -1;
  let outFd = -1;
  try {
    if (!fs.existsSync(backupPath)) {
      if (fs.existsSync(oldInlineBackupPath)) {
        fs.renameSync(oldInlineBackupPath, backupPath);
      } else if (p === rootPath) {
        fs.renameSync(rootPath, backupPath);
      } else {
        fs.copyFileSync(sourcePath, backupPath);
      }
      fs.utimesSync(backupPath, sourceStat.atime, sourceStat.mtime);
    }

    sourcePath = backupPath;
    sourceStat = fs.statSync(sourcePath);
    inFd = fs.openSync(sourcePath, "r");
    outFd = fs.openSync(tempPath, "w");
    if (!readLogHeader(inFd)) throw new Error("not an SSL log file");

    const fileHeader = Buffer.alloc(16);
    HEADER_MAGIC.copy(fileHeader, 0);
    fileHeader.writeInt32BE(HEADER_VERSION, 12);
    fs.writeSync(outFd, fileHeader, 0, fileHeader.length);

    const Referee = loadRefereeType();
    const refereeTrimState: RefereeTrimState = {
      previousScore: { blue: null, yellow: null },
      seenEvents: new Set(),
    };
    let off = 16;
    let intervalIdx = 0;
    let elapsedBefore = 0n;
    const baseTs = intervals[0].start;
    const recHead = Buffer.alloc(16);
    while (off + 16 <= sourceStat.size) {
      const n = fs.readSync(inFd, recHead, 0, 16, off);
      if (n < 16) break;
      const ts = recHead.readBigInt64BE(0);
      const type = recHead.readInt32BE(8);
      const size = recHead.readInt32BE(12);
      const payloadOff = off + 16;
      if (size < 0 || payloadOff + size > sourceStat.size) break;

      while (intervalIdx < intervals.length && ts > intervals[intervalIdx].end) {
        elapsedBefore += intervals[intervalIdx].end - intervals[intervalIdx].start;
        intervalIdx++;
      }

      const interval = intervals[intervalIdx];
      const inProgressInterval = !!(interval && ts >= interval.start && ts <= interval.end);
      const payload = Buffer.alloc(size);
      fs.readSync(inFd, payload, 0, size, payloadOff);
      let keep = inProgressInterval;
      if (!keep && type === REC_TYPE.referee) {
        try {
          keep = refereeTrimKeepReason(Referee, payload, refereeTrimState);
        } catch {
          keep = false;
        }
      } else if (type === REC_TYPE.referee) {
        try { refereeTrimKeepReason(Referee, payload, refereeTrimState); } catch { /* ignore */ }
      }

      if (keep) {
        const newHead = Buffer.alloc(16);
        const mappedTs = inProgressInterval && interval
          ? baseTs + elapsedBefore + (ts - interval.start)
          : baseTs + elapsedBefore;
        newHead.writeBigInt64BE(mappedTs, 0);
        newHead.writeInt32BE(type, 8);
        newHead.writeInt32BE(size, 12);
        fs.writeSync(outFd, newHead, 0, newHead.length);
        fs.writeSync(outFd, payload, 0, payload.length);
      }

      off = payloadOff + size;
    }
  } catch (e) {
    try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
    throw e;
  } finally {
    if (inFd !== -1) { try { fs.closeSync(inFd); } catch { /* ignore */ } }
    if (outFd !== -1) { try { fs.closeSync(outFd); } catch { /* ignore */ } }
  }

  fs.renameSync(tempPath, trimmedPath);
  fs.utimesSync(trimmedPath, sourceStat.atime, sourceStat.mtime);
  if (fs.existsSync(rootPath)) fs.unlinkSync(rootPath);
  try { fs.unlinkSync(sslLogPath(id)); } catch { /* export is version-specific */ }
  try { fs.unlinkSync(csvLogPath(id)); } catch { /* export is version-specific */ }

  const updated = listLogs().find((f) => f.id === id);
  if (!updated) throw new Error("trimmed log not found");
  return updated;
}

export function restoreLogBackup(id: string): LogFileInfo {
  const p = logPath(id);
  if (!p) throw new Error("log not found");
  const legacyOriginalId = legacyTrimmedOriginalId(id);
  const canonicalId = legacyOriginalId ?? id;
  const backupPath = backupLogPath(canonicalId);
  const oldInlineBackupPath =
    existingOldInlineBackupPath(canonicalId) ?? oldInlineBackupPathForLogPath(rootLogPath(canonicalId));
  const legacyOriginalPath = legacyOriginalId ? existingRootLogPath(legacyOriginalId) : null;

  let restoredId = canonicalId;
  if (fs.existsSync(backupPath)) {
    const backupStat = fs.statSync(backupPath);
    try { fs.unlinkSync(trimmedLogPath(id)); } catch { /* ignore */ }
    try { fs.unlinkSync(trimmedLogPath(canonicalId)); } catch { /* ignore */ }
    const currentRootPath = existingRootLogPath(canonicalId);
    if (currentRootPath) try { fs.unlinkSync(currentRootPath); } catch { /* ignore */ }
    ensureRecordingsDir();
    fs.renameSync(backupPath, rootLogPath(canonicalId));
    fs.utimesSync(rootLogPath(canonicalId), backupStat.atime, backupStat.mtime);
    try { fs.unlinkSync(sslLogPath(canonicalId)); } catch { /* export is version-specific */ }
    try { fs.unlinkSync(csvLogPath(canonicalId)); } catch { /* export is version-specific */ }
  } else if (fs.existsSync(oldInlineBackupPath)) {
    const backupStat = fs.statSync(oldInlineBackupPath);
    try { fs.unlinkSync(p); } catch { /* ignore */ }
    ensureRecordingsDir();
    fs.renameSync(oldInlineBackupPath, rootLogPath(canonicalId));
    fs.utimesSync(rootLogPath(canonicalId), backupStat.atime, backupStat.mtime);
    try { fs.unlinkSync(sslLogPath(canonicalId)); } catch { /* export is version-specific */ }
    try { fs.unlinkSync(csvLogPath(canonicalId)); } catch { /* export is version-specific */ }
  } else if (legacyOriginalId && legacyOriginalPath && fs.existsSync(legacyOriginalPath)) {
    // Older trim implementation created a second *_trimmed.rlog next to the
    // original. Recover by deleting that trimmed copy so the original is shown.
    fs.unlinkSync(p);
    restoredId = legacyOriginalId;
    try { fs.unlinkSync(sslLogPath(legacyOriginalId)); } catch { /* export is version-specific */ }
    try { fs.unlinkSync(csvLogPath(legacyOriginalId)); } catch { /* export is version-specific */ }
  } else {
    throw new Error("backup not found");
  }

  const updated = listLogs().find((f) => f.id === restoredId);
  if (!updated) throw new Error("restored log not found");
  return updated;
}

async function writeAll(stream: Writable, chunk: Buffer): Promise<void> {
  if (!stream.write(chunk)) await once(stream, "drain");
}

export async function exportLogForSslLogTools(id: string): Promise<LogFileInfo> {
  const p = logPath(id);
  if (!p) throw new Error("log not found");
  const st = fs.statSync(p);
  ensureSslLogToolsDir();

  const outPath = sslLogPath(id);
  const tempPath = `${outPath}.tmp-${process.pid}-${Date.now()}`;
  let fd = -1;
  const gzip = createGzip();
  const out = fs.createWriteStream(tempPath);
  const done = new Promise<void>((resolve, reject) => {
    gzip.on("error", reject);
    out.on("error", reject);
    out.on("finish", resolve);
  });
  gzip.pipe(out);

  try {
    fd = fs.openSync(p, "r");
    if (!readLogHeader(fd)) throw new Error("not an SSL log file");

    const fileHeader = Buffer.alloc(16);
    HEADER_MAGIC.copy(fileHeader, 0);
    fileHeader.writeInt32BE(HEADER_VERSION, 12);
    await writeAll(gzip, fileHeader);

    let off = 16;
    const recHead = Buffer.alloc(16);
    while (off + 16 <= st.size) {
      const n = fs.readSync(fd, recHead, 0, 16, off);
      if (n < 16) break;
      const ts = recHead.readBigInt64BE(0);
      const type = recHead.readInt32BE(8);
      const size = recHead.readInt32BE(12);
      const payloadOff = off + 16;
      if (size < 0 || payloadOff + size > st.size) break;

      const exportType =
        type === REC_TYPE.vision ? SSL_LOGTOOLS_TYPE.vision2014 :
        type === REC_TYPE.referee ? SSL_LOGTOOLS_TYPE.referee :
        null;
      if (exportType !== null) {
        const payload = Buffer.alloc(size);
        fs.readSync(fd, payload, 0, size, payloadOff);
        const newHead = Buffer.alloc(16);
        newHead.writeBigInt64BE(ts, 0);
        newHead.writeInt32BE(exportType, 8);
        newHead.writeInt32BE(size, 12);
        await writeAll(gzip, newHead);
        await writeAll(gzip, payload);
      }

      off = payloadOff + size;
    }

    gzip.end();
    await done;
    fs.renameSync(tempPath, outPath);
    fs.utimesSync(outPath, st.atime, st.mtime);
  } catch (e) {
    gzip.destroy();
    try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
    throw e;
  } finally {
    if (fd !== -1) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }

  const updated = listLogs().find((f) => f.id === id);
  if (!updated) throw new Error("exported log not found");
  return updated;
}

const CSV_COLUMNS = [
  "timestamp_ns", "timestamp_ms", "record_type", "stream", "team", "robot_id", "camera_id", "frame_number",
  "x", "y", "orientation", "confidence",
  "stage", "command", "blue_score", "yellow_score", "event_types",
  "vx", "vy", "w", "battery", "kick_load", "has_ball",
  "c_speed_m1", "c_speed_m2", "c_speed_m3", "c_speed_m4",
  "d_speed_m1", "d_speed_m2", "d_speed_m3", "d_speed_m4",
  "error_m1", "error_m2", "error_m3", "error_m4",
  "current_m1", "current_m2", "current_m3", "current_m4",
  "pwm_m1", "pwm_m2", "pwm_m3", "pwm_m4",
  "charge", "dribbler", "kick_strength", "dribbler_speed", "front", "chip",
  "robot_locked_to_move",
] as const;

function csvCell(value: unknown): string {
  if (value == null) return "";
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvRow(values: Record<string, unknown>): string {
  return CSV_COLUMNS.map((key) => csvCell(values[key])).join(",") + "\n";
}

function timestampBase(ts: bigint, type: number, stream: string): Record<string, unknown> {
  return {
    timestamp_ns: ts.toString(),
    timestamp_ms: Number(ts / 1_000_000n),
    record_type: type,
    stream,
  };
}

export async function exportLogAsCsv(id: string): Promise<LogFileInfo> {
  const p = logPath(id);
  if (!p) throw new Error("log not found");
  const st = fs.statSync(p);
  ensureCsvDir();

  const VisionWrapper = loadVisionWrapperType();
  const Referee = loadRefereeType();
  const Feedback = loadFeedbackType();
  const WrapperMessage = loadWrapperMessageType();

  const outPath = csvLogPath(id);
  const tempPath = `${outPath}.tmp-${process.pid}-${Date.now()}`;
  let fd = -1;
  const out = fs.createWriteStream(tempPath);
  try {
    fd = fs.openSync(p, "r");
    if (!readLogHeader(fd)) throw new Error("not an SSL log file");
    await writeAll(out, Buffer.from(CSV_COLUMNS.join(",") + "\n"));

    let off = 16;
    const recHead = Buffer.alloc(16);
    while (off + 16 <= st.size) {
      const n = fs.readSync(fd, recHead, 0, 16, off);
      if (n < 16) break;
      const ts = recHead.readBigInt64BE(0);
      const type = recHead.readInt32BE(8);
      const size = recHead.readInt32BE(12);
      const payloadOff = off + 16;
      if (size < 0 || payloadOff + size > st.size) break;
      const payload = Buffer.alloc(size);
      fs.readSync(fd, payload, 0, size, payloadOff);

      try {
        if (type === REC_TYPE.vision) {
          const obj = VisionWrapper.toObject(VisionWrapper.decode(payload), { defaults: true }) as {
            detection?: {
              camera_id?: number;
              frame_number?: number;
              balls?: Array<Record<string, number>>;
              robots_blue?: Array<Record<string, number>>;
              robots_yellow?: Array<Record<string, number>>;
            };
          };
          const det = obj.detection;
          if (det) {
            for (const ball of det.balls ?? []) {
              await writeAll(out, Buffer.from(csvRow({
                ...timestampBase(ts, type, "vision_ball"),
                camera_id: det.camera_id,
                frame_number: det.frame_number,
                x: ball.x,
                y: ball.y,
                confidence: ball.confidence,
              })));
            }
            for (const [team, robots] of [["blue", det.robots_blue ?? []], ["yellow", det.robots_yellow ?? []]] as const) {
              for (const robot of robots) {
                await writeAll(out, Buffer.from(csvRow({
                  ...timestampBase(ts, type, "vision_robot"),
                  team,
                  robot_id: robot.robot_id,
                  camera_id: det.camera_id,
                  frame_number: det.frame_number,
                  x: robot.x,
                  y: robot.y,
                  orientation: robot.orientation,
                  confidence: robot.confidence,
                })));
              }
            }
          }
        } else if (type === REC_TYPE.referee) {
          const obj = Referee.toObject(Referee.decode(payload), { defaults: true, enums: String, longs: Number }) as {
            stage?: string;
            command?: string;
            blue?: { score?: number };
            yellow?: { score?: number };
            game_events?: Array<{ type?: string }>;
          };
          await writeAll(out, Buffer.from(csvRow({
            ...timestampBase(ts, type, "referee"),
            stage: obj.stage,
            command: obj.command,
            blue_score: obj.blue?.score,
            yellow_score: obj.yellow?.score,
            event_types: (obj.game_events ?? []).map((e) => e.type).filter(Boolean).join(";"),
          })));
        } else if (type === REC_TYPE.feedback) {
          const fb = Feedback.toObject(Feedback.decode(payload), { defaults: true }) as Record<string, unknown>;
          await writeAll(out, Buffer.from(csvRow({
            ...timestampBase(ts, type, "feedback"),
            robot_id: fb.id,
            vx: fb.vx,
            vy: fb.vy,
            w: fb.w,
            battery: fb.batteryCharge,
            kick_load: fb.capacitorCharge,
            has_ball: fb.hasBall,
            c_speed_m1: fb.c_speed_m1,
            c_speed_m2: fb.c_speed_m2,
            c_speed_m3: fb.c_speed_m3,
            c_speed_m4: fb.c_speed_m4,
            d_speed_m1: fb.d_speed_m1,
            d_speed_m2: fb.d_speed_m2,
            d_speed_m3: fb.d_speed_m3,
            d_speed_m4: fb.d_speed_m4,
            error_m1: fb.error_m1,
            error_m2: fb.error_m2,
            error_m3: fb.error_m3,
            error_m4: fb.error_m4,
            current_m1: fb.current_m1,
            current_m2: fb.current_m2,
            current_m3: fb.current_m3,
            current_m4: fb.current_m4,
            pwm_m1: fb.pwm_m1,
            pwm_m2: fb.pwm_m2,
            pwm_m3: fb.pwm_m3,
            pwm_m4: fb.pwm_m4,
          })));
        } else if (type === REC_TYPE.command) {
          const obj = WrapperMessage.toObject(WrapperMessage.decode(payload), { defaults: true }) as {
            command?: { speed?: Array<Record<string, unknown>> };
          };
          for (const speed of obj.command?.speed ?? []) {
            await writeAll(out, Buffer.from(csvRow({
              ...timestampBase(ts, type, "command"),
              robot_id: speed.id,
              vx: speed.vx,
              vy: speed.vy,
              w: speed.w,
              charge: speed.charge,
              dribbler: speed.dribbler,
              kick_strength: speed.kickStrength,
              dribbler_speed: speed.dribblerSpeed,
              front: speed.front,
              chip: speed.chip,
              robot_locked_to_move: speed.robotLockedToMove,
            })));
          }
        }
      } catch {
        await writeAll(out, Buffer.from(csvRow(timestampBase(ts, type, "decode_error"))));
      }

      off = payloadOff + size;
    }
    out.end();
    await once(out, "finish");
    fs.renameSync(tempPath, outPath);
    fs.utimesSync(outPath, st.atime, st.mtime);
  } catch (e) {
    out.destroy();
    try { fs.unlinkSync(tempPath); } catch { /* ignore */ }
    throw e;
  } finally {
    if (fd !== -1) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }

  const updated = listLogs().find((f) => f.id === id);
  if (!updated) throw new Error("exported CSV not found");
  return updated;
}

export function importSslLogToolsLog(input: Buffer, name?: string): LogFileInfo {
  ensureRecordingsDir();
  const raw = input.subarray(0, 2).equals(Buffer.from([0x1f, 0x8b]))
    ? gunzipSync(input)
    : input;
  if (raw.length < 16 || raw.subarray(0, 12).toString("utf8") !== "SSL_LOG_FILE") {
    throw new Error("not an SSL log file");
  }

  const startedAt = Date.now();
  const iso = new Date(startedAt).toISOString().replace(/[:.]/g, "-");
  const safeName = safeLogName(name?.replace(/\.log(?:\.gz)?$/i, "") || "imported-ssl-log");
  const out = uniqueRootLogPath(`${iso}_${safeName}`);

  const tempPath = `${out.p}.tmp-${process.pid}-${Date.now()}`;
  const chunks: Buffer[] = [];
  const fileHeader = Buffer.alloc(16);
  HEADER_MAGIC.copy(fileHeader, 0);
  fileHeader.writeInt32BE(HEADER_VERSION, 12);
  chunks.push(fileHeader);

  let off = 16;
  while (off + 16 <= raw.length) {
    const ts = raw.readBigInt64BE(off);
    const type = raw.readInt32BE(off + 8);
    const size = raw.readInt32BE(off + 12);
    const payloadOff = off + 16;
    if (size < 0 || payloadOff + size > raw.length) break;

    const localType =
      type === SSL_LOGTOOLS_TYPE.vision2014 ? REC_TYPE.vision :
      type === SSL_LOGTOOLS_TYPE.referee ? REC_TYPE.referee :
      null;
    if (localType !== null) {
      const newHead = Buffer.alloc(16);
      newHead.writeBigInt64BE(ts, 0);
      newHead.writeInt32BE(localType, 8);
      newHead.writeInt32BE(size, 12);
      chunks.push(newHead, raw.subarray(payloadOff, payloadOff + size));
    }

    off = payloadOff + size;
  }

  if (chunks.length === 1) throw new Error("no supported vision/referee records found");
  fs.writeFileSync(tempPath, Buffer.concat(chunks));
  fs.renameSync(tempPath, out.p);
  const updated = listLogs().find((f) => f.id === out.id);
  if (!updated) throw new Error("imported log not found");
  return updated;
}

export function deleteLog(id: string): boolean {
  const p = logPath(id);
  if (!p) return false;
  try {
    try { fs.unlinkSync(rootLogPath(id)); } catch { /* ignore */ }
    try { fs.unlinkSync(legacyRootLogPath(id)); } catch { /* ignore */ }
    try { fs.unlinkSync(trimmedLogPath(id)); } catch { /* ignore */ }
    try { fs.unlinkSync(backupLogPath(id)); } catch { /* ignore */ }
    try { fs.unlinkSync(sslLogPath(id)); } catch { /* ignore */ }
    try { fs.unlinkSync(csvLogPath(id)); } catch { /* ignore */ }
    try { fs.unlinkSync(oldInlineBackupPathForLogPath(rootLogPath(id))); } catch { /* ignore */ }
    try { fs.unlinkSync(oldInlineBackupPathForLogPath(legacyRootLogPath(id))); } catch { /* ignore */ }
    const legacyOriginalId = legacyTrimmedOriginalId(id);
    if (legacyOriginalId) {
      try { fs.unlinkSync(rootLogPath(legacyOriginalId)); } catch { /* ignore */ }
      try { fs.unlinkSync(legacyRootLogPath(legacyOriginalId)); } catch { /* ignore */ }
      try { fs.unlinkSync(trimmedLogPath(legacyOriginalId)); } catch { /* ignore */ }
      try { fs.unlinkSync(backupLogPath(legacyOriginalId)); } catch { /* ignore */ }
      try { fs.unlinkSync(sslLogPath(legacyOriginalId)); } catch { /* ignore */ }
      try { fs.unlinkSync(csvLogPath(legacyOriginalId)); } catch { /* ignore */ }
    }
    return true;
  } catch {
    return false;
  }
}
