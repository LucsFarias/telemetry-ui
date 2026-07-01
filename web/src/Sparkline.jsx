/**
 * Sparkline.jsx
 * Minimal auto-scaled SVG line for the stat tiles. Stretches to its container
 * width (viewBox + preserveAspectRatio="none").
 */

const W = 100;

export function Sparkline({ data, color = "#5aa9e6", height = 28, step = false, min, max }) {
  const series = (data ?? []).slice(-100);
  if (series.length < 2) {
    return <svg className="spark" viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" />;
  }

  const lo = min ?? Math.min(...series);
  const hi = max ?? Math.max(...series);
  const span = hi - lo || 1;
  const y = (v) => height - ((v - lo) / span) * height;
  const stepX = W / (series.length - 1);

  let pts;
  if (step) {
    const arr = [];
    for (let i = 0; i < series.length; i++) {
      const x = (i * stepX).toFixed(2);
      if (i > 0) arr.push(`${x},${y(series[i - 1]).toFixed(2)}`);
      arr.push(`${x},${y(series[i]).toFixed(2)}`);
    }
    pts = arr.join(" ");
  } else {
    pts = series.map((v, i) => `${(i * stepX).toFixed(2)},${y(v).toFixed(2)}`).join(" ");
  }

  return (
    <svg className="spark" viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
