/**
 * gc.ts
 * GcRegistry: keeps the latest SSL Game-Controller state — stage, command,
 * team info (name + score), stage_time_left, packet freshness. Fed by
 * decoded Referee packets from the GC multicast channel.
 *
 * Standard SSL GC multicast: 224.5.23.1:10003. Endpoint is editable in
 * Settings.network.gameController.
 */

const STALE_MS_DEFAULT = 3000;

export interface GcTeam {
  name: string;
  score: number;
  redCards: number;
  yellowCards: number;
  timeouts: number;
  timeoutTimeMs: number;
  goalkeeper: number;
}

export interface GcSnapshot {
  online: boolean;
  ageMs: number;
  stage: string;                  // enum string, e.g. NORMAL_FIRST_HALF
  command: string;                // enum string, e.g. HALT | STOP | NORMAL_START
  nextCommand: string | null;
  commandCounter: number;
  commandTimestampMicros: number;
  packetTimestampMicros: number;
  stageTimeLeftMs: number | null; // sint32 microseconds if present -> ms; null otherwise
  blue: GcTeam | null;
  yellow: GcTeam | null;
}

interface RawTeam {
  name?: string;
  score?: number;
  red_cards?: number;
  yellow_cards?: number;
  timeouts?: number;
  timeout_time?: number;
  goalkeeper?: number;
}
interface RawReferee {
  packet_timestamp?: number | string;   // uint64 → could be Long in protobufjs
  stage?: string;
  stage_time_left?: number;             // sint32 microseconds
  command?: string;
  next_command?: string | null;
  command_counter?: number;
  command_timestamp?: number | string;  // uint64 microseconds
  blue?: RawTeam;
  yellow?: RawTeam;
}

const num = (v: unknown, d = 0): number => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") { const n = Number(v); return Number.isFinite(n) ? n : d; }
  if (v && typeof v === "object" && "toNumber" in v) return (v as { toNumber: () => number }).toNumber();
  return d;
};

function mapTeam(t: RawTeam | undefined): GcTeam | null {
  if (!t) return null;
  return {
    name: t.name ?? "",
    score: num(t.score),
    redCards: num(t.red_cards),
    yellowCards: num(t.yellow_cards),
    timeouts: num(t.timeouts),
    timeoutTimeMs: Math.round(num(t.timeout_time) / 1000),
    goalkeeper: num(t.goalkeeper),
  };
}

export class GcRegistry {
  private lastPacket = 0;
  private packets = 0;

  private stage = "";
  private command = "";
  private nextCommand: string | null = null;
  private commandCounter = 0;
  private commandTs = 0;
  private packetTs = 0;
  private stageTimeLeftMs: number | null = null;
  private blue: GcTeam | null = null;
  private yellow: GcTeam | null = null;

  ingest(pkt: RawReferee): void {
    this.lastPacket = performance.now();
    this.packets++;
    if (typeof pkt.stage === "string") this.stage = pkt.stage;
    if (typeof pkt.command === "string") this.command = pkt.command;
    this.nextCommand = typeof pkt.next_command === "string" && pkt.next_command !== "HALT" ? pkt.next_command : null;
    if (typeof pkt.command_counter === "number") this.commandCounter = pkt.command_counter;
    if (pkt.command_timestamp !== undefined) this.commandTs = num(pkt.command_timestamp);
    if (pkt.packet_timestamp !== undefined) this.packetTs = num(pkt.packet_timestamp);
    if (typeof pkt.stage_time_left === "number") {
      this.stageTimeLeftMs = Math.round(pkt.stage_time_left / 1000);
    }
    if (pkt.blue) this.blue = mapTeam(pkt.blue);
    if (pkt.yellow) this.yellow = mapTeam(pkt.yellow);
  }

  view(staleMs: number = STALE_MS_DEFAULT): GcSnapshot {
    const now = performance.now();
    const online = this.lastPacket > 0 && now - this.lastPacket < staleMs;
    return {
      online,
      ageMs: this.lastPacket > 0 ? Math.round(now - this.lastPacket) : Infinity,
      stage: this.stage,
      command: this.command,
      nextCommand: this.nextCommand,
      commandCounter: this.commandCounter,
      commandTimestampMicros: this.commandTs,
      packetTimestampMicros: this.packetTs,
      stageTimeLeftMs: this.stageTimeLeftMs,
      blue: this.blue,
      yellow: this.yellow,
    };
  }

  get packetCount(): number {
    return this.packets;
  }

  clear(): void {
    this.lastPacket = 0;
    this.stage = "";
    this.command = "";
    this.nextCommand = null;
    this.commandCounter = 0;
    this.commandTs = 0;
    this.packetTs = 0;
    this.stageTimeLeftMs = null;
    this.blue = null;
    this.yellow = null;
  }
}
