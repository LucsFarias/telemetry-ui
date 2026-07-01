/**
 * MotorChartCard.jsx
 * One motor's chart card. Pages through that motor's metrics (current speed,
 * desired speed, speed error, motor current, pwm) via dots, and shows a ⚠ when
 * the current metric's latest value crosses its threshold.
 */

import { useState } from "react";
import { LineChart } from "./LineChart.jsx";

function buildMetrics(t, sc) {
  const overCurrent = (v) => {
    const a = Math.abs(v);
    return a >= t.currentCritical ? "critical" : a >= t.currentWarn ? "warn" : "";
  };
  const overSpeed = (v) => (Math.abs(v) >= sc.motorSpeedMax ? "warn" : "");
  return [
    { key: "speed", label: "current speed", unit: "rad/s", color: "#33c46a", alert: overSpeed },
    { key: "desiredSpeed", label: "desired speed", unit: "rad/s", color: "#4f8ef0", alert: overSpeed },
    { key: "error", label: "speed error", unit: "rad/s", color: "#e4484a" },
    { key: "current", label: "motor current", unit: "A", color: "#e0a92e", alert: overCurrent },
    { key: "pwm", label: "pwm", unit: "%", color: "#a970e0" },
  ];
}

export function MotorChartCard({ motor, hist, thresholds, scales }) {
  const metrics = buildMetrics(thresholds, scales);
  const [page, setPage] = useState(0);
  const metric = metrics[page];

  const series = hist.map((h) => h.r[metric.key][motor]);
  const latest = series.length ? series[series.length - 1] : 0;
  const level = metric.alert ? metric.alert(latest) : "";

  return (
    <div className={`chart-card ${level}`}>
      <div className="chart-head">
        <span className="chart-title">M{motor + 1}</span>
        {level ? <span className={`chart-warn ${level}`}>⚠</span> : null}
        <span className="chart-metric">{metric.label}</span>
      </div>

      <LineChart data={series} color={metric.color} unit={metric.unit} />

      <div className="chart-dots">
        {metrics.map((m, i) => (
          <button
            key={m.key}
            className={`dot-btn ${i === page ? "active" : ""}`}
            title={m.label}
            aria-label={m.label}
            onClick={() => setPage(i)}
          />
        ))}
      </div>
    </div>
  );
}
