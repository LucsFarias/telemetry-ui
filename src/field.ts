/**
 * field.ts
 * FieldRegistry: keeps the latest SSL-Vision field state — geometry (field
 * dimensions) plus the most recent position of every detected robot (blue &
 * yellow) and the ball, merged across cameras and expired after VISION_STALE_MS.
 *
 * SSL-Vision sends one SSL_DetectionFrame per camera at a high rate; a robot may
 * be seen by several cameras, so we key positions by (team, id) and keep the
 * freshest sighting rather than trusting any single frame to hold every robot.
 */

import { VISION_STALE_MS } from "./config";

export interface FieldGeometry {
  fieldLength: number; // mm, goal-to-goal (x)
  fieldWidth: number; // mm, touch-to-touch (y)
  goalWidth: number;
  goalDepth: number;
  boundaryWidth: number;
  penaltyAreaDepth: number;
  penaltyAreaWidth: number;
  centerCircleRadius: number;
  lineThickness: number;
  ballRadius: number;
}

export interface FieldRobot {
  team: "blue" | "yellow";
  id: number;
  x: number; // mm
  y: number; // mm
  orientation: number; // rad
}

export interface FieldBall {
  x: number;
  y: number;
}

export interface FieldSnapshot {
  online: boolean;
  ageMs: number;
  geometry: FieldGeometry | null;
  robots: FieldRobot[];
  ball: FieldBall | null;
}

interface RawRobot {
  confidence?: number;
  robot_id?: number;
  x?: number;
  y?: number;
  orientation?: number;
}
interface RawBall {
  confidence?: number;
  x?: number;
  y?: number;
}
interface RawWrapper {
  detection?: {
    balls?: RawBall[];
    robots_yellow?: RawRobot[];
    robots_blue?: RawRobot[];
  };
  geometry?: { field?: Record<string, number> };
}

const num = (v: number | undefined, d = 0) => (typeof v === "number" ? v : d);

function mapGeometry(f: Record<string, number>): FieldGeometry {
  return {
    fieldLength: num(f.field_length, 9000),
    fieldWidth: num(f.field_width, 6000),
    goalWidth: num(f.goal_width, 1000),
    goalDepth: num(f.goal_depth, 180),
    boundaryWidth: num(f.boundary_width, 300),
    penaltyAreaDepth: num(f.penalty_area_depth, 1000),
    penaltyAreaWidth: num(f.penalty_area_width, 2000),
    centerCircleRadius: num(f.center_circle_radius, 500),
    lineThickness: num(f.line_thickness, 10),
    ballRadius: num(f.ball_radius, 21.5),
  };
}

export class FieldRegistry {
  private geometry: FieldGeometry | null = null;
  private robots = new Map<string, { robot: FieldRobot; t: number }>();
  private ball: { ball: FieldBall; t: number } | null = null;
  private lastPacket = 0;
  private packets = 0;

  ingest(pkt: RawWrapper): void {
    const now = performance.now();
    this.lastPacket = now;
    this.packets++;

    if (pkt.geometry?.field) this.geometry = mapGeometry(pkt.geometry.field);

    const det = pkt.detection;
    if (!det) return;

    const upsert = (team: "blue" | "yellow", list: RawRobot[] | undefined) => {
      for (const r of list ?? []) {
        const id = num(r.robot_id);
        this.robots.set(`${team}-${id}`, {
          t: now,
          robot: { team, id, x: num(r.x), y: num(r.y), orientation: num(r.orientation) },
        });
      }
    };
    upsert("blue", det.robots_blue);
    upsert("yellow", det.robots_yellow);

    const balls = det.balls ?? [];
    if (balls.length) {
      const best = balls.reduce((a, c) => (num(c.confidence) > num(a.confidence) ? c : a));
      this.ball = { ball: { x: num(best.x), y: num(best.y) }, t: now };
    }
  }

  view(staleMs: number = VISION_STALE_MS): FieldSnapshot {
    const now = performance.now();

    const robots: FieldRobot[] = [];
    for (const [key, entry] of this.robots) {
      if (now - entry.t >= staleMs) this.robots.delete(key);
      else robots.push(entry.robot);
    }
    if (this.ball && now - this.ball.t >= staleMs) this.ball = null;

    robots.sort((a, b) => (a.team === b.team ? a.id - b.id : a.team < b.team ? -1 : 1));

    return {
      online: this.lastPacket > 0 && now - this.lastPacket < staleMs,
      ageMs: this.lastPacket > 0 ? Math.round(now - this.lastPacket) : Infinity,
      geometry: this.geometry,
      robots,
      ball: this.ball?.ball ?? null,
    };
  }

  get packetCount(): number {
    return this.packets;
  }

  clear(): void {
    this.geometry = null;
    this.robots.clear();
    this.ball = null;
    this.lastPacket = 0;
  }
}
