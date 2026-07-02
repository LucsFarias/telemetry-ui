/**
 * LineChart.jsx
 * Reusable auto-scaled SVG time-series line (zero-dep). Draws a faint grid, a
 * dashed zero baseline when the series crosses zero, the line, and the latest
 * value. Stretches to its container (viewBox + preserveAspectRatio="none",
 * non-scaling strokes keep line widths crisp).
 */

const W = 100;

export function LineChart({ data, color = "#5aa9e6", height = 120, unit = "" }) {
  const series = (data ?? []).slice(-200);

  if (series.length < 2) {
    return <div className="linechart empty"><span className="offline-status muted"><span className="dot off" />NO DATA</span></div>;
  }

  let min = Math.min(...series);
  let max = Math.max(...series);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const pad = (max - min) * 0.1;
  min -= pad;
  max += pad;
  const span = max - min;

  const y = (v) => height - ((v - min) / span) * height;
  const stepX = W / (series.length - 1);
  const pts = series.map((v, i) => `${(i * stepX).toFixed(2)},${y(v).toFixed(2)}`).join(" ");
  const zeroY = min < 0 && max > 0 ? y(0) : null;
  const latest = series[series.length - 1];

  return (
    <div className="linechart">
      <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" className="linechart-svg">
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} className="grid-line" x1="0" x2={W} y1={height * f} y2={height * f} />
        ))}
        {zeroY !== null ? <line className="zero-line" x1="0" x2={W} y1={zeroY} y2={zeroY} /> : null}
        <polyline
          points={pts}
          fill="none"
          stroke={color}
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="linechart-latest" style={{ color }}>
        {latest.toFixed(1)}
        {unit ? ` ${unit}` : ""}
      </div>
    </div>
  );
}
