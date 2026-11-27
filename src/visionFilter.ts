/**
 * visionFilter.ts
 * Per-robot Kalman filter for SSL-Vision detections (field frame, SI units).
 *
 * SSL-Vision sends raw per-camera detections: a robot in the overlap between two
 * cameras is reported twice with a few cm of disagreement, single frames can carry
 * a misplaced or misidentified robot, and no velocity is given. This filter:
 *   - fuses every camera into one constant-velocity estimate per robot (x, y, θ),
 *   - rejects detections that fall outside the innovation gate (outliers / id swaps),
 *     restarting the track only if the robot keeps showing up somewhere else,
 *   - hides a new track until it was confirmed by a few detections (ghosts).
 *
 * Shared by the live field view (field.ts) and the test analysis (testLog.ts), so
 * both can be compared with and without it.
 */

export interface VisionFilterParams {
  /** Std dev of a detection's position (m). Covers noise and camera-to-camera offset. */
  posMeasStd: number;
  /** Std dev of a detection's orientation (rad). */
  angMeasStd: number;
  /** Process noise: std dev of the unmodelled linear acceleration (m/s²). */
  accelStd: number;
  /** Process noise: std dev of the unmodelled angular acceleration (rad/s²). */
  angAccelStd: number;
  /** Squared Mahalanobis distance (x, y; 2 dof) above which a detection is an outlier. */
  gateChi2: number;
  /** Orientation innovation (in std devs) above which a detection is an outlier. */
  angGateSigma: number;
  /** Consecutive rejected detections after which the track restarts at the new spot. */
  maxRejects: number;
  /** Detections needed before a new track is reported. */
  minHits: number;
  /** Gap (s) after which a track is considered lost and restarts. */
  maxGapS: number;
}

export const DEFAULT_VISION_FILTER: VisionFilterParams = {
  posMeasStd: 0.015,
  angMeasStd: 0.04,
  accelStd: 4,
  angAccelStd: 40,
  gateChi2: 16, // ≈ 99.97 % for 2 dof
  angGateSigma: 5,
  maxRejects: 5,
  minHits: 3,
  maxGapS: 0.5,
};

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** 1-D constant-velocity Kalman state: [p, v] with covariance [[a, b], [b, c]]. */
class Axis {
  p: number;
  v = 0;
  a: number;
  b = 0;
  c: number;

  constructor(p: number, r: number, v0Var: number) {
    this.p = p;
    this.a = r;
    this.c = v0Var;
  }

  clone(): Axis {
    const o = new Axis(this.p, this.a, this.c);
    o.v = this.v;
    o.b = this.b;
    return o;
  }

  predict(dt: number, q: number): void {
    if (dt <= 0) return;
    this.p += this.v * dt;
    // P = F P Fᵀ + Q, F = [[1, dt], [0, 1]], Q = q·[[dt⁴/4, dt³/2], [dt³/2, dt²]]
    const dt2 = dt * dt;
    const a = this.a + 2 * dt * this.b + dt2 * this.c + (q * dt2 * dt2) / 4;
    const b = this.b + dt * this.c + (q * dt2 * dt) / 2;
    const c = this.c + q * dt2;
    this.a = a;
    this.b = b;
    this.c = c;
  }

  /** Innovation variance for a measurement with variance r. */
  s(r: number): number {
    return this.a + r;
  }

  update(y: number, r: number): void {
    const s = this.a + r;
    const k0 = this.a / s;
    const k1 = this.b / s;
    this.p += k0 * y;
    this.v += k1 * y;
    // P = (I - K H) P
    const a = (1 - k0) * this.a;
    const b = (1 - k0) * this.b;
    const c = this.c - k1 * this.b;
    this.a = a;
    this.b = b;
    this.c = c;
  }
}

export interface FilteredPose {
  t: number; // s
  x: number; // m
  y: number;
  w: number; // rad
  vx: number; // m/s
  vy: number;
  vw: number; // rad/s
}

export type UpdateResult = "accepted" | "rejected" | "restarted" | "started" | "stale";

export class PoseFilter {
  private x: Axis;
  private y: Axis;
  private w: Axis;
  private t: number;
  private hits = 1;
  private rejects = 0;

  constructor(t: number, x: number, y: number, w: number, private readonly prm: VisionFilterParams) {
    this.t = t;
    const r = prm.posMeasStd ** 2;
    this.x = new Axis(x, r, 4);
    this.y = new Axis(y, r, 4);
    this.w = new Axis(w, prm.angMeasStd ** 2, 100);
  }

  get confirmed(): boolean {
    return this.hits >= this.prm.minHits;
  }

  get lastT(): number {
    return this.t;
  }

  /** Feed one detection (capture time t in s, position in m, orientation in rad). */
  update(t: number, x: number, y: number, w: number): UpdateResult {
    const prm = this.prm;
    let dt = t - this.t;
    if (dt < -0.05) return "stale"; // older than what we already used
    if (dt > prm.maxGapS) {
      this.reset(t, x, y, w);
      return "restarted";
    }
    if (dt < 0) dt = 0; // same frame from another camera, slightly reordered

    // predict on copies: a rejected detection must not move the clock
    const px = this.x.clone();
    const py = this.y.clone();
    const pw = this.w.clone();
    const qa = prm.accelStd ** 2;
    px.predict(dt, qa);
    py.predict(dt, qa);
    pw.predict(dt, prm.angAccelStd ** 2);

    const r = prm.posMeasStd ** 2;
    const rw = prm.angMeasStd ** 2;
    const ex = x - px.p;
    const ey = y - py.p;
    const ew = wrap(w - pw.p);
    const d2 = (ex * ex) / px.s(r) + (ey * ey) / py.s(r);
    const dw = Math.abs(ew) / Math.sqrt(pw.s(rw));
    if (d2 > prm.gateChi2 || dw > prm.angGateSigma) {
      this.rejects++;
      if (this.rejects >= prm.maxRejects) {
        this.reset(t, x, y, w);
        return "restarted";
      }
      return "rejected";
    }

    px.update(ex, r);
    py.update(ey, r);
    pw.update(ew, rw);
    pw.p = wrap(pw.p);
    this.x = px;
    this.y = py;
    this.w = pw;
    if (t > this.t) this.t = t;
    this.hits++;
    this.rejects = 0;
    return "accepted";
  }

  pose(): FilteredPose {
    return { t: this.t, x: this.x.p, y: this.y.p, w: this.w.p, vx: this.x.v, vy: this.y.v, vw: this.w.v };
  }

  private reset(t: number, x: number, y: number, w: number): void {
    const r = this.prm.posMeasStd ** 2;
    this.x = new Axis(x, r, 4);
    this.y = new Axis(y, r, 4);
    this.w = new Axis(w, this.prm.angMeasStd ** 2, 100);
    this.t = t;
    this.hits = 1;
    this.rejects = 0;
  }
}

/** Counters for the evaluation script and the UI. */
export interface FilterStats {
  accepted: number;
  rejected: number;
  restarted: number;
  started: number;
  stale: number;
}

export const emptyFilterStats = (): FilterStats => ({ accepted: 0, rejected: 0, restarted: 0, started: 0, stale: 0 });

/** One PoseFilter per key (e.g. "blue-3"). */
export class VisionTracker {
  private readonly tracks = new Map<string, PoseFilter>();
  readonly stats: FilterStats = emptyFilterStats();

  constructor(private readonly prm: VisionFilterParams = DEFAULT_VISION_FILTER) {}

  /** Returns the filtered pose after this detection, or null while the track is unconfirmed or the detection was not used. */
  update(key: string, t: number, x: number, y: number, w: number): { pose: FilteredPose | null; result: UpdateResult } {
    let f = this.tracks.get(key);
    let result: UpdateResult;
    if (!f) {
      f = new PoseFilter(t, x, y, w, this.prm);
      this.tracks.set(key, f);
      result = "started";
    } else {
      result = f.update(t, x, y, w);
    }
    this.stats[result]++;
    const used = result !== "rejected" && result !== "stale";
    return { pose: used && f.confirmed ? f.pose() : null, result };
  }

  delete(key: string): void {
    this.tracks.delete(key);
  }

  clear(): void {
    this.tracks.clear();
  }
}
