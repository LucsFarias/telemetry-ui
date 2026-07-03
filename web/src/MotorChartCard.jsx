/**
 * MotorChartCard.jsx
 * One motor's chart card. The selected metric is controlled by the parent
 * (RobotDetail) so all four motor cards page together. Shows ⚠️ when the
 * current metric's latest value crosses its threshold.
 */

import { LineChart } from "./LineChart.jsx";

export function buildMetrics(t, sc) {
  const overSpeed = (v) => (Math.abs(v) >= sc.motorSpeedMax ? "warn" : "");
  return [
    { key: "speed", label: "motor current speed", unit: "rad/s", color: "#33c46a", alert: overSpeed },
    { key: "desiredSpeed", label: "motor desired speed", unit: "rad/s", color: "#4f8ef0", alert: overSpeed },
    { key: "error", label: "motor speed error", unit: "rad/s", color: "#e4484a" },
    { key: "current", label: "motor current raw", unit: "A", color: "#9ca3af" },
    { key: "pwm", label: "motor pwm", unit: "%", color: "#a970e0" },
    { key: "stallRisk", label: "stall risk", unit: "", color: "#f59e0b", alert: (v) => (v ? "warn" : "") },
  ];
}

export function MotorChartCard({ motor, hist, metric, yScale }) {
  const series = hist.map((h) => h.r[metric.key][motor]);
  const latest = series.length ? series[series.length - 1] : 0;
  const level = metric.alert ? metric.alert(latest) : "";
  const color = metric.colorFn ? metric.colorFn(latest) : metric.color;

  return (
    <div className={`chart-card ${level}`}>
      <div className="chart-head">
        <span className="chart-title">M{motor + 1}</span>
        {level ? <span className={`chart-warn ${level}`}>⚠️</span> : null}
        <span className="chart-metric">{metric.label}</span>
      </div>

      <LineChart data={series} color={color} unit={metric.unit} yMin={yScale?.min} yMax={yScale?.max} />
    </div>
  );
}
