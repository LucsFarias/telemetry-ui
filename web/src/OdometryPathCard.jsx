/**
 * OdometryPathCard.jsx
 * Odometry path since the last reset, next to the path the target speed says the
 * robot should have driven. Both start at (0, 0) facing +x at the reset, like the
 * level-3 metric in ssl-embedded docs/metrics.md (target × odometry):
 *   odometry  = on-robot pose, minus the pose at reset, rotated by −θ0
 *   reference = target_vx/vy/w integrated over the feedback timestamps
 * The history only keeps the last ~30 s, so reset right before a test.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import Plotly from "plotly.js-basic-dist-min";
import { CYAN, GREEN } from "./colors.js";

const GRID = "rgba(124, 129, 148, 0.22)";
const TEXT = "#d7dae3";
const MUTED = "#7c8194";
const MAX_DT_S = 0.5; // skip gaps (robot offline, replay seek)

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function buildPaths(samples) {
  if (!samples.length) return null;
  const o = samples[0].r.odometry;
  const c = Math.cos(-o.w);
  const s = Math.sin(-o.w);
  const odom = { x: [], y: [] };
  const ref = { x: [], y: [] };
  let rx = 0;
  let ry = 0;
  let rth = 0;
  let prevT = samples[0].t;
  for (const h of samples) {
    const dx = h.r.odometry.x - o.x;
    const dy = h.r.odometry.y - o.y;
    odom.x.push(c * dx - s * dy);
    odom.y.push(s * dx + c * dy);
    const dt = (h.t - prevT) / 1000;
    prevT = h.t;
    if (dt > 0 && dt < MAX_DT_S && h.r.target) {
      const { vx, vy, w } = h.r.target;
      const mid = rth + (w * dt) / 2;
      rx += (vx * Math.cos(mid) - vy * Math.sin(mid)) * dt;
      ry += (vx * Math.sin(mid) + vy * Math.cos(mid)) * dt;
      rth += w * dt;
    }
    ref.x.push(rx);
    ref.y.push(ry);
  }
  const last = samples[samples.length - 1].r.odometry;
  const ex = odom.x[odom.x.length - 1] - rx;
  const ey = odom.y[odom.y.length - 1] - ry;
  return {
    odom,
    ref,
    error: Math.hypot(ex, ey),
    headingDeg: (wrap(last.w - o.w - rth) * 180) / Math.PI,
  };
}

export function OdometryPathCard({ hist }) {
  const ref = useRef(null);
  const hasPlotRef = useRef(false);
  const [originT, setOriginT] = useState(null);
  const active = hist.length > 0 && hist[hist.length - 1].r.odometry?.active;

  // drop the reset when time jumps back (replay load/seek) or the reset left the history window
  const firstT = hist.length ? hist[0].t : null;
  const lastT = hist.length ? hist[hist.length - 1].t : null;
  useEffect(() => {
    if (originT !== null && lastT !== null && (lastT < originT || firstT > originT)) setOriginT(null);
  }, [firstT, lastT, originT]);

  const samples = useMemo(
    () => hist.filter((h) => h.r.odometry?.active && (originT === null || h.t >= originT)),
    [hist, originT],
  );
  const paths = useMemo(() => buildPaths(samples), [samples]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !paths) return;
    const data = [
      { type: "scatter", mode: "lines", name: "target", x: paths.ref.x, y: paths.ref.y, line: { color: CYAN, width: 1.6, dash: "dot" } },
      { type: "scatter", mode: "lines", name: "odometry", x: paths.odom.x, y: paths.odom.y, line: { color: GREEN, width: 1.8 } },
      {
        type: "scatter",
        mode: "markers",
        name: "now",
        x: [paths.odom.x[paths.odom.x.length - 1]],
        y: [paths.odom.y[paths.odom.y.length - 1]],
        marker: { color: GREEN, size: 7 },
        hoverinfo: "skip",
      },
    ];
    const layout = {
      autosize: true,
      height: 220,
      margin: { l: 30, r: 8, t: 6, b: 22 },
      paper_bgcolor: "rgba(0,0,0,0)",
      plot_bgcolor: "rgba(0,0,0,0)",
      font: { color: TEXT, family: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", size: 10 },
      showlegend: false,
      hovermode: "closest",
      xaxis: { color: MUTED, gridcolor: GRID, zerolinecolor: GRID, fixedrange: true, title: { text: "x (m)", standoff: 2 } },
      yaxis: { color: MUTED, gridcolor: GRID, zerolinecolor: GRID, fixedrange: true, scaleanchor: "x", scaleratio: 1 },
    };
    Plotly.react(el, data, layout, { displayModeBar: false, responsive: true, scrollZoom: false });
    hasPlotRef.current = true;
  }, [paths]);

  useEffect(() => () => {
    if (hasPlotRef.current && ref.current) Plotly.purge(ref.current);
  }, []);

  const reset = () => setOriginT(hist.length ? hist[hist.length - 1].t : null);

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
      {!active ? (
        <div className="body-speed-note">odometry off on this robot (old firmware or not started)</div>
      ) : paths && samples.length >= 2 ? (
        <>
          <div ref={ref} className="plotly-chart" style={{ minHeight: 220 }} />
          <div className="odometry-stats">
            <span>error {(paths.error * 100).toFixed(1)} cm</span>
            <span>heading {paths.headingDeg >= 0 ? "+" : ""}{paths.headingDeg.toFixed(1)}°</span>
            <span>{originT === null ? "last ~30 s" : "since reset"}</span>
          </div>
        </>
      ) : (
        <div className="body-speed-note">waiting for odometry samples…</div>
      )}
    </div>
  );
}
