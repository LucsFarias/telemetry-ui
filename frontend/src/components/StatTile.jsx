/**
 * StatTile.jsx
 * A big-number stat tile: label, value (+ unit), qualitative sub-label, and an
 * optional sparkline. Mirrors the Battery/Charge/Vx/... tiles in the wireframe.
 */

import { Sparkline } from "./Sparkline.jsx";

export function StatTile({ label, value, unit, sub, color, spark, sparkColor, sparkStep, sparkMin, sparkMax, wide = false }) {
  return (
    <div className={`stat-tile ${wide ? "wide" : ""}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value" style={color ? { color } : undefined}>
        {value}
        {unit ? <span className="stat-unit">{unit}</span> : null}
      </div>
      <div className="stat-sub">{sub}</div>
      {spark ? (
        <Sparkline data={spark} color={sparkColor || color} step={sparkStep} min={sparkMin} max={sparkMax} />
      ) : null}
    </div>
  );
}
