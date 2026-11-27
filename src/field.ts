/**
 * field.ts
 * FieldRegistry: keeps the latest SSL-Vision field state — geometry (field
 * dimensions) plus the most recent position of every detected robot (blue &
 * yellow) and the ball, merged across cameras and expired after VISION_STALE_MS.
 *
 * SSL-Vision sends one SSL_DetectionFrame per camera at a high rate; a robot may
 * be seen by several cameras, so we key positions by (team, id) and keep the
 * freshest sighting rather than trusting any single frame to hold every robot.
 *
 * With the vision filter on (setFilter), robot detections go through a per-robot
 * Kalman filter (visionFilter.ts) instead: cameras are fused, outliers rejected and
 * velocity comes from the filter state.
 */

import { VISION_STALE_MS } from "./config";
import { VisionTracker, type FilterStats } from "./visionFilter";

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
  /** Velocity estimated from vision (mm/s, field frame); 0 until two sightings. */
  vx: number;
  vy: number;
  /** Acceleration from the filtered velocity (mm/s², field frame). */
  ax: number;
  ay: number;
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
    t_capture?: number; // s, vision server clock (same for every camera)
    balls?: RawBall[];
    robots_yellow?: RawRobot[];
    robots_blue?: RawRobot[];
  };
  geometry?: { field?: Record<string, number> };
}

const num = (v: number | undefined, d = 0) => (typeof v === "number" ? v : d);

/**
 * Velocity from consecutive vision sightings, smoothed with an exponential
 * filter: robots seen by two cameras in the overlap jump a few mm between
 * frames, which raw differences turn into noise.
 */
const VEL_TAU_S = 0.15;     // filter time constant
const VEL_MIN_DT_S = 0.02;  // ignore sightings closer than this (other camera, same instant)
const VEL_MAX_DT_S = 0.5;   // longer gap: lost track, restart from zero
const ACC_TAU_S = 0.25;     // acceleration is a second derivative: smooth it more

interface Track {
  robot: FieldRobot;
  t: number;        // freshness clock (performance.now() live, replay ms)
  capS: number;     // capture time of the position the velocity is based on
  baseX: number;
  baseY: number;
}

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
  private robots = new Map<string, Track>();
  private ball: { ball: FieldBall; t: number } | null = null;
  private lastPacket = 0;
  private packets = 0;
  private filterOn = false;
  private tracker = new VisionTracker();

  /** Turns the Kalman vision filter on/off; tracks restart so the two modes never mix. */
  setFilter(on: boolean): void {
    if (on === this.filterOn) return;
    this.filterOn = on;
    this.robots.clear();
    this.tracker = new VisionTracker();
  }

  get filtering(): boolean {
    return this.filterOn;
  }

  get filterStats(): FilterStats {
    return this.tracker.stats;
  }

  ingest(pkt: RawWrapper, now = performance.now()): void {
    this.lastPacket = now;
    this.packets++;

    if (pkt.geometry?.field) this.geometry = mapGeometry(pkt.geometry.field);

    const det = pkt.detection;
    if (!det) return;

    // capture time keeps velocity right in replay and immune to network jitter;
    // packets without it fall back to the arrival clock
    const capS = typeof det.t_capture === "number" && det.t_capture > 0 ? det.t_capture : now / 1000;
    const upsert = (team: "blue" | "yellow", list: RawRobot[] | undefined) => {
      for (const r of list ?? []) {
        const id = num(r.robot_id);
        const key = `${team}-${id}`;
        const x = num(r.x);
        const y = num(r.y);
        const prev = this.robots.get(key);
        if (this.filterOn) {
          this.upsertFiltered(team, id, key, capS, x, y, num(r.orientation), now, prev);
          continue;
        }
        let vx = 0;
        let vy = 0;
        let ax = 0;
        let ay = 0;
        let baseX = x;
        let baseY = y;
        let baseCap = capS;
        if (prev) {
          const dt = capS - prev.capS;
          if (dt > 0 && dt < VEL_MIN_DT_S) {
            // same instant from another camera: keep the old base and velocity
            vx = prev.robot.vx; vy = prev.robot.vy;
            ax = prev.robot.ax; ay = prev.robot.ay;
            baseX = prev.baseX; baseY = prev.baseY; baseCap = prev.capS;
          } else if (dt >= VEL_MIN_DT_S && dt <= VEL_MAX_DT_S) {
            const a = 1 - Math.exp(-dt / VEL_TAU_S);
            vx = prev.robot.vx + a * ((x - prev.baseX) / dt - prev.robot.vx);
            vy = prev.robot.vy + a * ((y - prev.baseY) / dt - prev.robot.vy);
            const b = 1 - Math.exp(-dt / ACC_TAU_S);
            ax = prev.robot.ax + b * ((vx - prev.robot.vx) / dt - prev.robot.ax);
            ay = prev.robot.ay + b * ((vy - prev.robot.vy) / dt - prev.robot.ay);
          }
          // dt <= 0 (out of order) or > max (lost track): restart at zero
        }
        this.robots.set(key, {
          t: now,
          capS: baseCap,
          baseX,
          baseY,
          robot: { team, id, x, y, orientation: num(r.orientation), vx, vy, ax, ay },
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

  /** Filter mode: Kalman pose/velocity; acceleration from the filtered velocity, smoothed as above. */
  private upsertFiltered(
    team: "blue" | "yellow", id: number, key: string,
    capS: number, x: number, y: number, w: number, now: number, prev: Track | undefined,
  ): void {
    const { pose } = this.tracker.update(key, capS, x / 1000, y / 1000, w);
    if (!pose) return; // outlier, stale or not yet confirmed: keep showing the previous estimate
    const vx = pose.vx * 1000;
    const vy = pose.vy * 1000;
    let ax = 0;
    let ay = 0;
    let baseCap = pose.t;
    let baseVx = vx;
    let baseVy = vy;
    if (prev) {
      const dt = pose.t - prev.capS;
      if (dt >= 0 && dt < VEL_MIN_DT_S) {
        // same instant (other camera): keep the acceleration base
        ax = prev.robot.ax; ay = prev.robot.ay;
        baseCap = prev.capS; baseVx = prev.baseX; baseVy = prev.baseY;
      } else if (dt >= VEL_MIN_DT_S && dt <= VEL_MAX_DT_S) {
        const b = 1 - Math.exp(-dt / ACC_TAU_S);
        ax = prev.robot.ax + b * ((vx - prev.baseX) / dt - prev.robot.ax);
        ay = prev.robot.ay + b * ((vy - prev.baseY) / dt - prev.robot.ay);
      }
    }
    this.robots.set(key, {
      t: now,
      capS: baseCap,
      // in filter mode the base is the velocity the acceleration is measured from
      baseX: baseVx,
      baseY: baseVy,
      robot: { team, id, x: pose.x * 1000, y: pose.y * 1000, orientation: pose.w, vx, vy, ax, ay },
    });
  }

  view(staleMs: number = VISION_STALE_MS, now = performance.now()): FieldSnapshot {
    const robots: FieldRobot[] = [];
    for (const [key, entry] of this.robots) {
      if (now - entry.t >= staleMs) {
        this.robots.delete(key);
        this.tracker.delete(key);
      } else robots.push(entry.robot);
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
    this.tracker = new VisionTracker();
    this.ball = null;
    this.lastPacket = 0;
  }
}
