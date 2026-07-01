/**
 * Sparkline.jsx
 * Minimal auto-scaled SVG line for the stat tiles. Stretches to its container
 * width (viewBox + preserveAspectRatio="none").
 */

const W = 100;

export function Sparkline({ data, color = "#5aa9e6", height = 28 }) {
  const series = (data ?? []).slice(-100);
  if (series.length < 2) {
    return <svg className="spark" viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" />;
  }

  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;
  const stepX = W / (series.length - 1);
  const pts = series
    .map((v, i) => `${(i * stepX).toFixed(2)},${(height - ((v - min) / span) * height).toFixed(2)}`)
    .join(" ");

  return (
    <svg className="spark" viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
