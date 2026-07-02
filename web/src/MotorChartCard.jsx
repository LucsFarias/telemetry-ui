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
    { key: "speed", label: "current speed", unit: "rad/s", color: "#33c46a", alert: overSpeed },
    { key: "desiredSpeed", label: "desired speed", unit: "rad/s", color: "#4f8ef0", alert: overSpeed },
    { key: "error", label: "speed error", unit: "rad/s", color: "#e4484a" },
    { key: "current", label: "motor current disabled", unit: "A", color: "#9ca3af", disabled: true },
    { key: "pwm", label: "pwm", unit: "%", color: "#a970e0" },
  ];
}

export function MotorChartCard({ motor, hist, metric }) {
  const series = hist.map((h) => h.r[metric.key][motor]);
  const latest = series.length ? series[series.length - 1] : 0;
  const level = !metric.disabled && metric.alert ? metric.alert(latest) : "";

  return (
    <div className={`chart-card ${level} ${metric.disabled ? "disabled" : ""}`}>
      <div className="chart-head">
        <span className="chart-title">M{motor + 1}</span>
        {level ? <span className={`chart-warn ${level}`}>⚠️</span> : null}
        <span className="chart-metric">{metric.label}</span>
      </div>

      {metric.disabled ? (
        <div className="linechart disabled">unavailable</div>
      ) : (
        <LineChart data={series} color={metric.color} unit={metric.unit} />
      )}
    </div>
  );
}
