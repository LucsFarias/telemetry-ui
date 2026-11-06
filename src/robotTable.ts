/**
 * robotTable.ts
 * Robot id <-> Raspberry IP bindings, shared with ssl-pi's
 * `src/namingResolution.py` (main branch). Same file, same format:
 *
 *   <repo>/generated/namingResolution/robot_table.json
 *   { "4": { "ip": "199.199.1.124", "last_seen": "2026-11-04 15:02:11" }, ... }
 *
 * The robot id lives on the main board and Raspberries are swapped between
 * robots, so bindings are LEARNED from the source address of Feedback packets
 * (ARP-style) and "one robot per Raspberry": binding an IP drops any other id
 * that pointed to it.
 *
 * Writes merge onto the current file (like the Python save_table) and replace
 * it atomically. The Python side's msvcrt/fcntl lock is not taken here, so a
 * write racing a resolver run can at worst lose that run's newest binding,
 * which the next feedback packet re-learns.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const TABLE_PATH = process.env.TELEMETRY_ROBOT_TABLE?.trim()
  ? path.resolve(process.env.TELEMETRY_ROBOT_TABLE.trim())
  : path.resolve(here, "../../generated/namingResolution/robot_table.json");

const SAVE_EVERY_MS = 5000;

export interface Binding {
  ip: string;
  last_seen: string; // "YYYY-MM-DD HH:MM:SS" local time, as written by Python
}

export type Table = Record<string, Binding>;

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function loadFile(): Table {
  try {
    const raw = JSON.parse(fs.readFileSync(TABLE_PATH, "utf8")) as Record<string, Partial<Binding>>;
    const out: Table = {};
    for (const [k, v] of Object.entries(raw ?? {})) {
      if (/^\d+$/.test(k) && typeof v?.ip === "string") out[k] = { ip: v.ip, last_seen: String(v.last_seen ?? "") };
    }
    return out;
  } catch {
    return {};
  }
}

function bind(table: Table, id: string, entry: Binding): void {
  for (const k of Object.keys(table)) if (k !== id && table[k].ip === entry.ip) delete table[k];
  table[id] = entry;
}

export class RobotTable {
  private learned: Table = {}; // bindings learned by this process, not yet saved
  private cache: Table = loadFile();
  private lastSave = 0;
  private dirty = false;
  private lastError: string | null = null;

  get path(): string {
    return TABLE_PATH;
  }

  /** Record that `ip` just sent feedback for robot `id`. Cheap; saves are throttled. */
  observe(id: number, ip: string): void {
    const key = String(id);
    const prev = this.cache[key];
    const entry = { ip, last_seen: stamp() };
    // new/changed binding: save soon; same binding: only refresh last_seen occasionally
    if (!prev || prev.ip !== ip) this.dirty = true;
    bind(this.learned, key, entry);
    bind(this.cache, key, entry);
    const now = Date.now();
    if (now - this.lastSave >= SAVE_EVERY_MS && (this.dirty || now - this.lastSave >= 60_000)) this.save();
  }

  /** Merge this run's bindings onto the file (newest last_seen wins), atomically. */
  save(): void {
    this.lastSave = Date.now();
    if (!Object.keys(this.learned).length) return;
    try {
      const merged = loadFile();
      for (const [id, entry] of Object.entries(this.learned)) {
        const cur = merged[id];
        if (!cur || cur.last_seen <= entry.last_seen) bind(merged, id, entry);
      }
      fs.mkdirSync(path.dirname(TABLE_PATH), { recursive: true });
      const tmp = `${TABLE_PATH}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(sortKeys(merged), null, 2));
      fs.renameSync(tmp, TABLE_PATH);
      this.cache = merged;
      this.learned = {};
      this.dirty = false;
      this.lastError = null;
    } catch (e) {
      this.lastError = (e as Error).message;
    }
  }

  /** Re-read the file (picks up bindings learned by namingResolution.py). */
  reload(): void {
    const file = loadFile();
    for (const [id, entry] of Object.entries(this.learned)) bind(file, id, entry);
    this.cache = file;
  }

  view(): { path: string; error: string | null; entries: Array<{ id: number } & Binding> } {
    return {
      path: TABLE_PATH,
      error: this.lastError,
      entries: Object.entries(this.cache)
        .map(([id, b]) => ({ id: Number(id), ...b }))
        .sort((a, b) => a.id - b.id),
    };
  }
}

function sortKeys(t: Table): Table {
  const out: Table = {};
  for (const k of Object.keys(t).sort()) out[k] = t[k];
  return out;
}
