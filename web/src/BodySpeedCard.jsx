/**
 * BodySpeedCard.jsx
 * Body speed, target × measured: target = firmware command after the accel limits
 * (target_vx/vy/w), measured = wheel speeds through the forward kinematics (vx/vy/w).
 * The gap between the two lines is the speed-tracking error (docs/metrics.md level 2
 * in ssl-embedded). Old firmware sends target = 0.
 */

import { PlotlyChart } from "./PlotlyChart.jsx";
import { CYAN, GREEN } from "./colors.js";

const AXES = [
  { key: "vx", label: "vx", unit: "m/s" },
  { key: "vy", label: "vy", unit: "m/s" },
  { key: "w", label: "ω", unit: "rad/s" },
];

export function BodySpeedCard({ hist }) {
  const recent = hist.slice(-200);
  const latest = recent.length ? recent[recent.length - 1].r : null;
  const hasTarget = recent.some((h) => h.r.target && (h.r.target.vx || h.r.target.vy || h.r.target.w));

  return (
    <div className="chart-card body-speed-card">
      <div className="chart-head">
        <span className="chart-title">Body speed</span>
        <span className="chart-metric">
          <span className="swatch-line" style={{ background: CYAN }} /> target
          <span className="swatch-line" style={{ background: GREEN }} /> measured
        </span>
      </div>
      {!hasTarget ? <div className="body-speed-note">no target in feedback (old firmware or idle)</div> : null}
      {AXES.map((axis) => {
        const target = recent.map((h) => h.r.target?.[axis.key] ?? 0);
        const measured = recent.map((h) => h.r[axis.key]);
        const err = latest ? latest[axis.key] - (latest.target?.[axis.key] ?? 0) : 0;
        return (
          <div className="body-speed-row" key={axis.key}>
            <span className="body-speed-label">
              {axis.label}
              <span className="body-speed-err">Δ {err >= 0 ? "+" : ""}{err.toFixed(2)}</span>
            </span>
            <PlotlyChart
              series={[
                { id: "target", label: "target", data: target, color: CYAN },
                { id: "measured", label: "measured", data: measured, color: GREEN },
              ]}
              unit={axis.unit}
              height={70}
              showSeriesInHover
            />
          </div>
        );
      })}
    </div>
  );
}
