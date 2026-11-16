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
  yellowCardTimesMs: number[];
  foulCounter: number;
  ballPlacementFailures: number;
  canPlaceBall: boolean | null;
  maxAllowedBots: number | null;
  botSubstitutionIntent: boolean;
  botSubstitutionAllowed: boolean;
  timeouts: number;
  timeoutTimeMs: number;
  goalkeeper: number;
}

export interface GcGameEvent {
  id: string;
  type: string;
  label: string;
  team: "blue" | "yellow" | null;
  bot: number | null;
  message: string;
  createdAtMs: number | null;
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
  currentActionTimeRemainingMs: number | null;
  blue: GcTeam | null;
  yellow: GcTeam | null;
  gameEvents: GcGameEvent[];
}

interface RawTeam {
  name?: string;
  score?: number;
  red_cards?: number;
  yellow_card_times?: unknown[];
  yellow_cards?: number;
  foul_counter?: number;
  ball_placement_failures?: number;
  can_place_ball?: boolean;
  max_allowed_bots?: number;
  bot_substitution_intent?: boolean;
  bot_substitution_allowed?: boolean;
  timeouts?: number;
  timeout_time?: number;
  goalkeeper?: number;
}
interface RawGameEvent {
  id?: string;
  type?: string;
  origin?: string[];
  created_timestamp?: number | string | { toNumber: () => number };
  [key: string]: unknown;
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
  current_action_time_remaining?: number;
  game_events?: RawGameEvent[];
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
    yellowCardTimesMs: (t.yellow_card_times ?? [])
      .map((v) => Math.round(num(v) / 1000))
      .filter((v) => Number.isFinite(v)),
    foulCounter: num(t.foul_counter),
    ballPlacementFailures: num(t.ball_placement_failures),
    canPlaceBall: typeof t.can_place_ball === "boolean" ? t.can_place_ball : null,
    maxAllowedBots: t.max_allowed_bots == null ? null : num(t.max_allowed_bots),
    botSubstitutionIntent: !!t.bot_substitution_intent,
    botSubstitutionAllowed: !!t.bot_substitution_allowed,
    timeouts: num(t.timeouts),
    timeoutTimeMs: Math.round(num(t.timeout_time) / 1000),
    goalkeeper: num(t.goalkeeper),
  };
}

function teamColor(v: unknown): "blue" | "yellow" | null {
  if (typeof v !== "string") return null;
  const s = v.toLowerCase();
  if (s === "blue") return "blue";
  if (s === "yellow") return "yellow";
  return null;
}

function humanizeType(type: string): string {
  return (type || "UNKNOWN_GAME_EVENT_TYPE")
    .replace(/_SKIPPED$/, "")
    .replace(/^UNKNOWN_GAME_EVENT_TYPE$/, "Unknown event")
    .toLowerCase()
    .split("_")
    .map((w) => w ? w[0].toUpperCase() + w.slice(1) : w)
    .join(" ");
}

function eventPayload(e: RawGameEvent): Record<string, unknown> | null {
  for (const [key, value] of Object.entries(e)) {
    if (key === "id" || key === "type" || key === "origin" || key === "created_timestamp") continue;
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  }
  return null;
}

function firstNumber(obj: Record<string, unknown> | null, keys: string[]): number | null {
  if (!obj) return null;
  for (const key of keys) {
    const value = num(obj[key], Number.NaN);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function firstString(obj: Record<string, unknown> | null, keys: string[]): string | null {
  if (!obj) return null;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function mapGameEvent(e: RawGameEvent): GcGameEvent {
  const payload = eventPayload(e);
  const team = teamColor(payload?.by_team ?? payload?.kicking_team);
  const bot = firstNumber(payload, ["by_bot", "violator", "kicking_bot"]);
  const details: string[] = [];
  if (team) details.push(team);
  if (bot != null) details.push(`#${bot}`);

  const speed = firstNumber(payload, ["initial_ball_speed", "speed", "crash_speed"]);
  if (speed != null) details.push(`${speed.toFixed(2)} m/s`);
  const distance = firstNumber(payload, ["distance", "remaining_distance", "pushed_distance"]);
  if (distance != null) details.push(`${distance.toFixed(2)} m`);
  const duration = firstNumber(payload, ["duration", "time", "time_taken"]);
  if (duration != null) details.push(`${duration.toFixed(1)} s`);
  const reason = firstString(payload, ["reason", "message"]);
  if (reason) details.push(reason);

  return {
    id: e.id ?? `${e.type ?? "event"}-${num(e.created_timestamp)}`,
    type: e.type ?? "UNKNOWN_GAME_EVENT_TYPE",
    label: humanizeType(e.type ?? "UNKNOWN_GAME_EVENT_TYPE"),
    team,
    bot,
    message: details.join(" · "),
    createdAtMs: e.created_timestamp == null ? null : Math.round(num(e.created_timestamp) / 1000),
  };
}

export class GcRegistry {
  private lastPacket = 0;
  private hasPacket = false; // replay time starts at 0, so lastPacket = 0 is a real packet
  private packets = 0;

  private stage = "";
  private command = "";
  private nextCommand: string | null = null;
  private commandCounter = 0;
  private commandTs = 0;
  private packetTs = 0;
  private stageTimeLeftMs: number | null = null;
  private currentActionTimeRemainingMs: number | null = null;
  private blue: GcTeam | null = null;
  private yellow: GcTeam | null = null;
  private gameEvents: GcGameEvent[] = [];

  /** `now`: performance.now() live, replay ms in replay (same base as view()). */
  ingest(pkt: RawReferee, now: number = performance.now()): void {
    this.lastPacket = now;
    this.hasPacket = true;
    this.packets++;
    if (typeof pkt.stage === "string") this.stage = pkt.stage;
    if (typeof pkt.command === "string") this.command = pkt.command;
    this.nextCommand = typeof pkt.next_command === "string" && pkt.next_command !== "HALT" ? pkt.next_command : null;
    if (typeof pkt.command_counter === "number") this.commandCounter = pkt.command_counter;
    if (pkt.command_timestamp !== undefined) this.commandTs = num(pkt.command_timestamp);
    if (pkt.packet_timestamp !== undefined) this.packetTs = num(pkt.packet_timestamp);
    this.stageTimeLeftMs = typeof pkt.stage_time_left === "number"
      ? Math.round(pkt.stage_time_left / 1000)
      : null;
    this.currentActionTimeRemainingMs = typeof pkt.current_action_time_remaining === "number"
      ? Math.round(pkt.current_action_time_remaining / 1000)
      : null;
    if (pkt.blue) this.blue = mapTeam(pkt.blue);
    if (pkt.yellow) this.yellow = mapTeam(pkt.yellow);
    this.gameEvents = Array.isArray(pkt.game_events) ? pkt.game_events.map(mapGameEvent) : [];
  }

  view(staleMs: number = STALE_MS_DEFAULT, now: number = performance.now()): GcSnapshot {
    const age = Math.max(0, now - this.lastPacket);
    const online = this.hasPacket && age < staleMs;
    return {
      online,
      ageMs: this.hasPacket ? Math.round(age) : Infinity,
      stage: this.stage,
      command: this.command,
      nextCommand: this.nextCommand,
      commandCounter: this.commandCounter,
      commandTimestampMicros: this.commandTs,
      packetTimestampMicros: this.packetTs,
      stageTimeLeftMs: this.stageTimeLeftMs,
      currentActionTimeRemainingMs: this.currentActionTimeRemainingMs,
      blue: this.blue,
      yellow: this.yellow,
      gameEvents: this.gameEvents,
    };
  }

  get packetCount(): number {
    return this.packets;
  }

  clear(): void {
    this.lastPacket = 0;
    this.hasPacket = false;
    this.stage = "";
    this.command = "";
    this.nextCommand = null;
    this.commandCounter = 0;
    this.commandTs = 0;
    this.packetTs = 0;
    this.stageTimeLeftMs = null;
    this.currentActionTimeRemainingMs = null;
    this.blue = null;
    this.yellow = null;
    this.gameEvents = [];
  }
}
