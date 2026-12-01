/**
 * OdometryPathCard.jsx
 * Odometry path since the page opened (or the last Reset), next to the path the
 * target speed says the robot should have driven. Both start at (0, 0) facing +x
 * at the origin, like the level-3 metric in ssl-embedded docs/metrics.md
 * (target × odometry):
 *   odometry  = on-robot pose (global frame), minus the pose at the origin,
 *               rotated by −θ0
 *   reference = target_vx/vy/w integrated over the feedback timestamps
 *
 * The path is accumulated incrementally from new history samples, so it is not
 * limited to the 30 s history window and the origin never slides: the old
 * version re-anchored on the oldest sample of the window every frame (the whole
 * path drifted/rotated) and, memoized on a history array mutated in place, it
 * froze on its first frame.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import Plotly from "plotly.js-basic-dist-min";
import { CYAN, GREEN } from "../../lib/colors.js";

const GRID = "rgba(124, 129, 148, 0.22)";
const TEXT = "#d7dae3";
const MUTED = "#7c8194";
const MAX_DT_S = 0.5;      // feedback gap longer than this: don't integrate the reference across it
const MIN_STEP_M = 0.002;  // store a path point only after it moved this much (keeps arrays small)
const MAX_POINTS = 20000;  // per path; halved (every other point) beyond this

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function newPath(startAfterT) {
  return {
    lastT: startAfterT,  // samples with t <= lastT are already consumed
    origin: null,        // { x, y, w, c, s } pose at the origin
    prevT: null,
    rx: 0, ry: 0, rth: 0, // reference integrator
    cur: { x: 0, y: 0, w: 0 }, // current odometry relative to origin
    odom: { x: [], y: [] },
    ref: { x: [], y: [] },
  };
}

function pushPoint(path, x, y) {
  const n = path.x.length;
  if (n && Math.hypot(x - path.x[n - 1], y - path.y[n - 1]) < MIN_STEP_M) return;
  path.x.push(x);
  path.y.push(y);
  if (path.x.length > MAX_POINTS) {
    path.x = path.x.filter((_, i) => i % 2 === 0);
    path.y = path.y.filter((_, i) => i % 2 === 0);
  }
}

/** Feeds samples newer than path.lastT into the path (mutates it). */
function consume(path, hist) {
  let i = hist.length;
  while (i > 0 && hist[i - 1].t > path.lastT) i--;
  for (; i < hist.length; i++) {
    const h = hist[i];
    path.lastT = h.t;
    const pose = h.r.odometry;
    if (!pose?.active) {
      path.prevT = null; // odometry stopped: don't bridge the gap
      continue;
    }
    if (!path.origin) {
      path.origin = { x: pose.x, y: pose.y, w: pose.w, c: Math.cos(-pose.w), s: Math.sin(-pose.w) };
      path.prevT = h.t;
      pushPoint(path.odom, 0, 0);
      pushPoint(path.ref, 0, 0);
      continue;
    }
    const o = path.origin;
    const dx = pose.x - o.x;
    const dy = pose.y - o.y;
    path.cur = { x: o.c * dx - o.s * dy, y: o.s * dx + o.c * dy, w: wrap(pose.w - o.w) };
    pushPoint(path.odom, path.cur.x, path.cur.y);

    const dt = path.prevT === null ? 0 : (h.t - path.prevT) / 1000;
    path.prevT = h.t;
    if (dt > 0 && dt < MAX_DT_S && h.r.target) {
      const { vx, vy, w } = h.r.target;
      const mid = path.rth + (w * dt) / 2;
      path.rx += (vx * Math.cos(mid) - vy * Math.sin(mid)) * dt;
      path.ry += (vx * Math.sin(mid) + vy * Math.cos(mid)) * dt;
      path.rth += w * dt;
      pushPoint(path.ref, path.rx, path.ry);
    }
  }
}

export function OdometryPathCard({ hist }) {
  const plotRef = useRef(null);
  const hasPlotRef = useRef(false);
  const pathRef = useRef(null);
  // { t } when the user pressed Reset (path starts after that sample), else null
  const [resetAt, setResetAt] = useState(null);
  const active = hist.length > 0 && !!hist[hist.length - 1].r.odometry?.active;
  const lastT = hist.length ? hist[hist.length - 1].t : null;

  const view = useMemo(() => {
    let path = pathRef.current;
    const wantStart = resetAt ? resetAt.t : -Infinity;
    // restart on Reset, or when the timeline jumped: time went backwards, or
    // the history no longer reaches the last consumed sample (replay seek
    // forward, or a robot back after >30 s silent)
    const firstT = hist.length ? hist[0].t : null;
    const jumped = path && path.lastT !== -Infinity && firstT !== null && (lastT < path.lastT || firstT > path.lastT);
    if (!path || path.startedAfter !== wantStart || jumped) {
      path = newPath(wantStart);
      path.startedAfter = wantStart;
      pathRef.current = path;
    }
    consume(path, hist);
    if (!path.origin) return null;
    return {
      // copies: Plotly.react needs new arrays to redraw
      odom: { x: path.odom.x.concat(path.cur.x), y: path.odom.y.concat(path.cur.y) },
      ref: { x: path.ref.x.slice(), y: path.ref.y.slice() },
      now: path.cur,
      error: Math.hypot(path.cur.x - path.rx, path.cur.y - path.ry),
      headingDeg: (wrap(path.cur.w - path.rth) * 180) / Math.PI,
      points: path.odom.x.length,
    };
  }, [hist, lastT, resetAt]);

  // a time jump (replay seek) also drops a pending manual reset
  useEffect(() => {
    if (resetAt && lastT !== null && lastT < resetAt.t) setResetAt(null);
  }, [lastT, resetAt]);

  useEffect(() => {
    const el = plotRef.current;
    if (!el || !view) return;
    const data = [
      { type: "scatter", mode: "lines", name: "target", x: view.ref.x, y: view.ref.y, line: { color: CYAN, width: 1.6, dash: "dot" } },
      { type: "scatter", mode: "lines", name: "odometry", x: view.odom.x, y: view.odom.y, line: { color: GREEN, width: 1.8 } },
      {
        type: "scatter",
        mode: "markers",
        name: "now",
        x: [view.now.x],
        y: [view.now.y],
        marker: { color: GREEN, size: 7 },
        hoverinfo: "skip",
      },
    ];
    // keep a minimum ±10 cm view so a robot standing still is not zoomed to noise
    const xs = view.odom.x.concat(view.ref.x);
    const ys = view.odom.y.concat(view.ref.y);
    let minX = 0, maxX = 0, minY = 0, maxY = 0;
    for (const v of xs) { if (v < minX) minX = v; if (v > maxX) maxX = v; }
    for (const v of ys) { if (v < minY) minY = v; if (v > maxY) maxY = v; }
    const span = Math.max(0.2, maxX - minX, maxY - minY) * 1.15;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const layout = {
      autosize: true,
      height: 220,
      margin: { l: 34, r: 8, t: 6, b: 26 },
      paper_bgcolor: "rgba(0,0,0,0)",
      plot_bgcolor: "rgba(0,0,0,0)",
      font: { color: TEXT, family: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", size: 10 },
      showlegend: false,
      hovermode: "closest",
      xaxis: { color: MUTED, gridcolor: GRID, zerolinecolor: GRID, fixedrange: true, range: [cx - span / 2, cx + span / 2], title: { text: "x (m)", standoff: 2 } },
      // equal scale; the y range follows from the x range and the plot size
      yaxis: { color: MUTED, gridcolor: GRID, zerolinecolor: GRID, fixedrange: true, range: [cy - span / 2, cy + span / 2], scaleanchor: "x", scaleratio: 1 },
    };
    Plotly.react(el, data, layout, { displayModeBar: false, responsive: true, scrollZoom: false });
    hasPlotRef.current = true;
  }, [view]);

  useEffect(() => () => {
    if (hasPlotRef.current && plotRef.current) Plotly.purge(plotRef.current);
  }, []);

  const reset = () => {
    if (lastT !== null) setResetAt({ t: lastT });
  };

  return (
    <div className="chart-card odometry-card">
      <div className="chart-head">
        <span className="chart-title">Odometry path</span>
        <span className="chart-metric">
          <span className="swatch-line" style={{ background: CYAN }} /> target
          <span className="swatch-line" style={{ background: GREEN }} /> odometry
        </span>
        <button className="btn small" type="button" onClick={reset} disabled={!active}>Reset</button>
      </div>
      {!active && !view ? (
        <div className="body-speed-note">odometry off on this robot (old firmware or not started)</div>
      ) : (
        <>
          <div ref={plotRef} className="plotly-chart" style={{ minHeight: 220, display: view ? undefined : "none" }} />
          {view ? (
            <div className="odometry-stats">
              <span>error {(view.error * 100).toFixed(1)} cm</span>
              <span>heading {view.headingDeg >= 0 ? "+" : ""}{view.headingDeg.toFixed(1)}°</span>
              <span>{resetAt ? "since reset" : "since page open"}</span>
              {!active ? <span>odometry off now</span> : null}
            </div>
          ) : (
            <div className="body-speed-note">waiting for odometry samples…</div>
          )}
        </>
      )}
    </div>
  );
}
