/**
 * BodySpeedCard.jsx
 * Body speed, command × target × measured:
 *   command  = what the PC sent (this UI, another computer, or the replayed
 *              .rlog command records), the command in effect at each feedback;
 *   target   = firmware command after the accel limits (target_vx/vy/w);
 *   measured = wheel speeds through the forward kinematics (vx/vy/w).
 * command → target is the accel limiting, target → measured is the speed-tracking
 * error (docs/metrics.md level 2 in ssl-embedded). Old firmware sends target = 0.
 */

import { PlotlyChart } from "../../components/PlotlyChart.jsx";
import { CYAN, GREEN, YELLOW } from "../../lib/colors.js";

const AXES = [
  { key: "vx", label: "vx", unit: "m/s" },
  { key: "vy", label: "vy", unit: "m/s" },
  { key: "w", label: "ω", unit: "rad/s" },
];

/** `hist` is already a time window of full-rate samples (RobotDetail). */
export function BodySpeedCard({ hist }) {
  const latest = hist.length ? hist[hist.length - 1].r : null;
  const hasTarget = hist.some((h) => h.r.target && (h.r.target.vx || h.r.target.vy || h.r.target.w));
  const hasCommand = hist.some((h) => h.r.command);
  const source = latest?.command?.source;

  return (
    <div className="chart-card body-speed-card">
      <div className="chart-head">
        <span className="chart-title">Body speed</span>
        <span className="chart-metric">
          {hasCommand ? (
            <>
              <span className="swatch-line" style={{ background: YELLOW }} /> command
              {source ? <small className="body-speed-src">({source})</small> : null}
            </>
          ) : null}
          <span className="swatch-line" style={{ background: CYAN }} /> target
          <span className="swatch-line" style={{ background: GREEN }} /> measured
        </span>
      </div>
      {!hasTarget ? <div className="body-speed-note">no target in feedback (old firmware or idle)</div> : null}
      {AXES.map((axis) => {
        const target = hist.map((h) => h.r.target?.[axis.key] ?? 0);
        const measured = hist.map((h) => h.r[axis.key]);
        const command = hist.map((h) => h.r.command?.[axis.key] ?? 0);
        const err = latest ? latest[axis.key] - (latest.target?.[axis.key] ?? 0) : 0;
        return (
          <div className="body-speed-row" key={axis.key}>
            <span className="body-speed-label">
              {axis.label}
              <span className="body-speed-err">Δ {err >= 0 ? "+" : ""}{err.toFixed(2)}</span>
            </span>
            <PlotlyChart
              series={[
                ...(hasCommand ? [{ id: "command", label: "command", data: command, color: YELLOW }] : []),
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
