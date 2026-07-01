/**
 * Bar.jsx
 * Two tiny "chart" primitives built from divs (no chart library — fast for the
 * dense 16-robot grid):
 *   - Bar:       left-to-right fill (battery, kick load, motor current |x|)
 *   - SignedBar: center-zero fill, grows left for negative / right for positive
 *                (motor velocity, which is signed)
 */

export function Bar({ label, value, max, min = 0, unit = "", digits = 2, color }) {
  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  return (
    <div className="bar-row">
      <span className="bar-label">{label}</span>
      <div className="bar-track">
        <div className="bar-fill" style={{ width: `${pct}%`, background: color }} />
      </div>
      <span className="bar-val">
        {value.toFixed(digits)}
        {unit}
      </span>
    </div>
  );
}

export function SignedBar({ label, value, max, unit = "", digits = 2, color }) {
  const half = Math.min(100, (Math.abs(value) / max) * 100) / 2; // half-width per side
  const negative = value < 0;
  const style = {
    width: `${half}%`,
    background: color,
    marginLeft: negative ? `${50 - half}%` : "50%",
  };
  return (
    <div className="bar-row">
      <span className="bar-label">{label}</span>
      <div className="bar-track signed">
        <div className="bar-fill" style={style} />
      </div>
      <span className="bar-val">
        {value >= 0 ? "+" : ""}
        {value.toFixed(digits)}
        {unit}
      </span>
    </div>
  );
}
