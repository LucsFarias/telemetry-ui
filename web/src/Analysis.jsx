/**
 * Analysis.jsx
 * Multi-robot motor telemetry view. Each chart overlays the selected robots for
 * one motor/metric pair, so robot-to-robot behavior is directly comparable.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { usePageHeader } from "./PageHeaderContext.jsx";
import { RobotPattern } from "./RobotPattern.jsx";
import { buildMetrics } from "./MotorChartCard.jsx";
import { PlotlyChart } from "./PlotlyChart.jsx";
import { DEFAULT_SCALES, DEFAULT_THRESHOLDS, robotName } from "./defaults.js";

const MOTOR_INDEXES = [0, 1, 2, 3];
const ROBOT_COLORS = [
  "#5aa9e6",
  "#33c46a",
  "#e0a92e",
  "#e4484a",
  "#a970e0",
  "#22d3ee",
  "#f97316",
  "#f472b6",
];

function robotColor(id) {
  return ROBOT_COLORS[id % ROBOT_COLORS.length];
}

function fmtSampleTime(t) {
  if (t == null) return "—";
  if (t > 1_000_000_000_000) return new Date(t).toLocaleTimeString();
  return `${Math.round(t / 1000)}s`;
}

function chartScale(historyByRobot, selectedIds, metricKey) {
  // loop instead of Math.min(...values): full-rate history can exceed the
  // engine's argument limit with several robots selected
  let n = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const id of selectedIds) {
    for (const sample of historyByRobot[id] ?? []) {
      for (const motor of MOTOR_INDEXES) {
        const v = sample.r[metricKey]?.[motor];
        if (!Number.isFinite(v)) continue;
        n++;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
  }
  if (n < 2) return null;
  return { min, max };
}

function analysisSummary(historyByRobot, selectedIds, names) {
  let topRobot = null;
  let topRobotScore = 0;
  let maxPwm = null;
  let newestSample = null;

  for (const id of selectedIds) {
    let score = 0;
    for (const sample of historyByRobot[id] ?? []) {
      newestSample = newestSample == null ? sample.t : Math.max(newestSample, sample.t);
      for (const motor of MOTOR_INDEXES) {
        const pwm = sample.r.pwm?.[motor] ?? 0;
        const absPwm = Math.abs(pwm);
        score += absPwm;
        if (!maxPwm || absPwm > maxPwm.value) {
          maxPwm = { value: absPwm, id, motor };
        }
      }
    }
    if (score > topRobotScore) {
      topRobotScore = score;
      topRobot = id;
    }
  }

  return {
    selected: selectedIds.length,
    topRobot: topRobot == null ? "—" : `#${topRobot}`,
    topRobotSub: topRobot == null ? "no samples" : `${robotName(names, topRobot)} · highest total |PWM|`,
    maxPwm: maxPwm ? maxPwm.value.toFixed(1) : "—",
    maxPwmSub: maxPwm ? `#${maxPwm.id} M${maxPwm.motor + 1}` : "no samples",
    newest: fmtSampleTime(newestSample),
  };
}

function MetricMotorChart({ metric, motor, selectedIds, historyByRobot, names, yScale, newestT }) {
  const series = selectedIds.map((id) => ({
    id,
    label: `#${id}`,
    hoverLabel: `#${id}`,
    color: robotColor(id),
    data: (historyByRobot[id] ?? []).map((sample) => sample.r[metric.key]?.[motor]),
    // x = seconds before the newest sample, so robots with different feedback
    // rates (10 vs 100 Hz) line up in time instead of by sample index
    x: (historyByRobot[id] ?? []).map((sample) => (sample.t - newestT) / 1000),
  }));

  return (
    <div className="chart-card analysis-chart-card">
      <div className="chart-head">
        <span className="chart-title">M{motor + 1}</span>
        <span className="chart-metric">{metric.label}</span>
      </div>
      <PlotlyChart
        series={series}
        unit={metric.unit}
        yMin={yScale?.min}
        yMax={yScale?.max}
        height={130}
        showLegend={selectedIds.length > 1}
        showSeriesInHover
      />
    </div>
  );
}

export default function Analysis() {
  const { robots, config, replay, getHistory } = useTelemetry();
  const thresholds = config?.thresholds ?? DEFAULT_THRESHOLDS;
  const scales = config?.scales ?? DEFAULT_SCALES;
  const names = config?.names;
  const maxRobots = Math.max(1, Math.min(64, Number(config?.maxRobots) || 16));
  const robotIds = useMemo(() => Array.from({ length: maxRobots }, (_, i) => i), [maxRobots]);
  const availableRobotIds = useMemo(
    () => Object.keys(robots).map(Number).filter((id) => Number.isFinite(id)).sort((a, b) => a - b),
    [robots],
  );
  const [selectedIds, setSelectedIds] = useState([]);
  // "Clear charts" hides samples up to this time (per source)
  const [clearedAt, setClearedAt] = useState(null);
  const sourceRef = useRef("live");
  const userSelectedRef = useRef(false);
  const pausedReplay = !!(replay?.active && !replay.playing);
  const sourceKey = replay?.active ? `replay:${replay.sourceId}:${replay.epoch ?? 0}` : "live";

  useEffect(() => {
    setSelectedIds((ids) => ids.filter((id) => id < maxRobots));
  }, [maxRobots]);

  useEffect(() => {
    if (userSelectedRef.current || !availableRobotIds.length) return;
    setSelectedIds((ids) => (
      ids.some((id) => availableRobotIds.includes(id)) ? ids : [availableRobotIds[0]]
    ));
  }, [availableRobotIds]);

  useEffect(() => {
    if (sourceRef.current === sourceKey) return;
    // a different log (not a seek inside the same one) resets the selection
    const sameLog = sourceRef.current.split(":").slice(0, 2).join(":") === sourceKey.split(":").slice(0, 2).join(":");
    sourceRef.current = sourceKey;
    setClearedAt(null);
    if (!sameLog) {
      userSelectedRef.current = false;
      setSelectedIds([]);
    }
  }, [sourceKey]);

  // Shared full-rate history from TelemetryProvider (every feedback packet,
  // last 30 s). `robots` changes on every SSE frame, which re-reads it.
  const historyByRobot = useMemo(() => {
    const out = {};
    for (const id of selectedIds) {
      const hist = getHistory(id);
      out[id] = clearedAt == null ? hist : hist.filter((h) => h.t > clearedAt);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [robots, selectedIds, clearedAt, getHistory]);
  const newestT = useMemo(() => {
    let t = -Infinity;
    for (const hist of Object.values(historyByRobot)) if (hist.length) t = Math.max(t, hist[hist.length - 1].t);
    return Number.isFinite(t) ? t : 0;
  }, [historyByRobot]);

  const metrics = buildMetrics(thresholds, scales);
  const summary = useMemo(
    () => analysisSummary(historyByRobot, selectedIds, names),
    [historyByRobot, names, selectedIds],
  );
  const metricScales = useMemo(() => {
    const out = {};
    for (const metric of metrics) out[metric.key] = chartScale(historyByRobot, selectedIds, metric.key);
    return out;
  }, [historyByRobot, metrics, selectedIds]);

  const toggleRobot = (id) => {
    userSelectedRef.current = true;
    setSelectedIds((ids) =>
      ids.includes(id)
        ? ids.filter((x) => x !== id)
        : [...ids, id].sort((a, b) => a - b),
    );
  };

  usePageHeader({
    title: "Analysis",
  });

  return (
    <div className="analysis-page">
      <section className="analysis-controls">
        <div className="analysis-controls-head">
          <span>Select robots</span>
          <div className="analysis-actions">
            <button className="btn small" onClick={() => { userSelectedRef.current = true; setSelectedIds(availableRobotIds.length ? availableRobotIds : robotIds); }}>All</button>
            <button className="btn small" onClick={() => { userSelectedRef.current = true; setSelectedIds([]); }}>None</button>
            <button className="btn small" onClick={() => setClearedAt(newestT || null)}>Clear charts</button>
          </div>
        </div>
        <div className="analysis-robot-list">
          {robotIds.map((id) => (
            <button
              key={id}
              className={`analysis-robot-pill ${selectedIds.includes(id) ? "selected" : ""}`}
              onClick={() => toggleRobot(id)}
              type="button"
            >
              <RobotPattern id={id} size={22} />
              <span>#{id}</span>
              <i style={{ background: robotColor(id) }} />
            </button>
          ))}
        </div>
      </section>

      {selectedIds.length ? (
        <div className="analysis-chart-scroll">
          <section className="analysis-summary-grid">
            <div className="analysis-summary-card">
              <span>Selected robots</span>
              <b>{summary.selected}</b>
              <small>{availableRobotIds.length} with data</small>
            </div>
            <div className="analysis-summary-card">
              <span>Highest total PWM</span>
              <b>{summary.topRobot}</b>
              <small>{summary.topRobotSub}</small>
            </div>
            <div className="analysis-summary-card">
              <span>Max PWM sample</span>
              <b>{summary.maxPwm}</b>
              <small>{summary.maxPwmSub}</small>
            </div>
            <div className="analysis-summary-card">
              <span>Latest sample</span>
              <b>{summary.newest}</b>
              <small>{pausedReplay ? "held while paused" : "history window"}</small>
            </div>
          </section>
          {metrics.map((metric) => (
            <section className="analysis-metric-section" key={metric.key}>
              <div className="analysis-metric-head">
                <span>{metric.label}</span>
                <small>same scale across M1-M4; selected robots overlaid</small>
              </div>
              <div className="analysis-chart-grid">
                {MOTOR_INDEXES.map((motor) => (
                  <MetricMotorChart
                    key={`${metric.key}-${motor}`}
                    metric={metric}
                    motor={motor}
                    selectedIds={selectedIds}
                    historyByRobot={historyByRobot}
                    names={names}
                    yScale={metricScales[metric.key]}
                    newestT={newestT}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="analysis-empty">
          <span className="offline-status muted"><span className="dot off" />SELECT ONE OR MORE ROBOTS</span>
        </div>
      )}
    </div>
  );
}
