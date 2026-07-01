/**
 * RobotDetail.jsx
 * Per-robot detail: header, enlarged SSL pattern hero, and stat tiles (battery,
 * capacitor charge, IR ball, vx/vy/w) with sparklines from the live history.
 * Phase 4 fills the charts region on the right.
 */

import { useState } from "react";
import { useParams } from "react-router-dom";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { RobotPattern } from "./RobotPattern.jsx";
import { StatTile } from "./StatTile.jsx";
import { MotorChartCard, buildMetrics } from "./MotorChartCard.jsx";
import { FieldView } from "./FieldView.jsx";
import { ControlPanel } from "./ControlPanel.jsx";
import { robotStatus } from "./status.js";
import { batteryColor, capacityColor, CYAN } from "./colors.js";
import { DEFAULT_THRESHOLDS, DEFAULT_SCALES } from "./defaults.js";

const STATUS_LABEL = {
  empty: "no data",
  offline: "offline",
  ok: "online",
  warn: "warning",
  critical: "critical",
};

const dirLabel = (v, pos, neg, dead = 0.1) => (Math.abs(v) < dead ? "—" : v > 0 ? pos : neg);
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const formatAge = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60000)}m`);

export default function RobotDetail() {
  const { id } = useParams();
  const rid = Number(id);
  const { robots, config, getHistory, field } = useTelemetry();
  const data = robots[rid];
  const t = config?.thresholds ?? DEFAULT_THRESHOLDS;
  const sc = config?.scales ?? DEFAULT_SCALES;
  const st = robotStatus(data);
  const online = !!(data && data.online);

  const hist = getHistory(rid);
  const series = (pick) => hist.map((h) => pick(h.r));

  const metrics = buildMetrics(t, sc);
  const [page, setPage] = useState(0);
  const metric = metrics[page];
  const prevMetric = () => setPage((p) => (p - 1 + metrics.length) % metrics.length);
  const nextMetric = () => setPage((p) => (p + 1) % metrics.length);

  return (
    <div className="detail">
      <div className="detail-body">
        <div className="detail-left">
          {/*
            Hero pattern size is tuned so the left column (hero + stat grid)
            matches the height of the right column (.detail-charts: metric-nav
            header + 2×2 motor charts). If you change the right column's height
            (e.g. add/remove a chart row or the nav header), re-tune this size
            so both columns stay the same height. Keep this comment.
          */}
          <div className="robot-hero">
            <RobotPattern id={rid} size={100} />
            <div className="hero-info">
              <div className="hero-title">
                <span className="hero-id">#{rid}</span> - {config?.names?.[rid] || `Robot ${rid}`}
              </div>
              <div className="hero-status">
                <span className={`online-pill ${online ? "on" : "off"}`}>
                  <span className={`dot ${online ? "on" : "off"}`} />
                  {online ? "ONLINE" : "OFFLINE"}
                </span>
                {online && data.alerts.length > 0 ? (
                  <span className={`detail-status ${st}`}>{STATUS_LABEL[st]}</span>
                ) : null}
                {!online ? (
                  <span className="detail-age">
                    {data ? `last seen ${formatAge(data.ageMs)} ago` : "never seen"}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          {data ? (
            <div className="stat-grid">
              <StatTile
                label={`${data.battery <= t.batteryWarn ? "🪫" : "🔋"} Battery`}
                value={data.battery.toFixed(2)}
                unit="V"
                sub={`${Math.round(clamp((data.battery - sc.batteryEmpty) / (sc.batteryFull - sc.batteryEmpty), 0, 1) * 100)}%`}
                color={batteryColor(data.battery, t)}
                spark={series((r) => r.battery)}
              />
              <StatTile
                label={<><span className="bolt">⚡</span> Charge</>}
                value={data.kickLoad.toFixed(0)}
                unit="%"
                sub={data.kickLoad >= t.capacityCritical ? "charged" : data.kickLoad >= t.capacityWarn ? "charging" : "discharged"}
                color={capacityColor(data.kickLoad, t)}
                spark={series((r) => r.kickLoad)}
                sparkColor={capacityColor(data.kickLoad, t)}
              />
              <StatTile
                label="IR Ball"
                value={<span className={`ir-light ${data.irBall ? "on" : "off"}`}>💡</span>}
                sub={data.irBall ? "detected" : "none"}
                spark={series((r) => (r.irBall ? 1 : 0))}
                sparkColor="#33c46a"
                sparkStep
                sparkMin={0}
                sparkMax={1}
              />

              <StatTile
                label="Vx"
                value={data.vx.toFixed(1)}
                unit="m/s"
                sub={dirLabel(data.vx, "forward", "backward")}
                color={Math.abs(data.vx) > sc.bodySpeedMax ? "#e4484a" : undefined}
                spark={series((r) => r.vx)}
                sparkColor={CYAN}
              />
              <StatTile
                label="Vy"
                value={data.vy.toFixed(1)}
                unit="m/s"
                sub={dirLabel(data.vy, "left", "right")}
                color={Math.abs(data.vy) > sc.bodySpeedMax ? "#e4484a" : undefined}
                spark={series((r) => r.vy)}
                sparkColor={CYAN}
              />
              <StatTile
                label="W"
                value={data.w.toFixed(1)}
                unit="rad/s"
                sub={dirLabel(data.w, "counterclockwise", "clockwise")}
                spark={series((r) => r.w)}
                sparkColor={CYAN}
              />
            </div>
          ) : (
            <div className="charts-placeholder">no data for robot {rid}</div>
          )}
        </div>

        <div className="detail-charts">
          <div className="motor-charts-head">
            <button className="chart-nav" onClick={prevMetric} aria-label="previous metric">‹</button>
            <div className="chart-nav-mid">
              <span className="chart-nav-label">{metric.label}</span>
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
            <button className="chart-nav" onClick={nextMetric} aria-label="next metric">›</button>
          </div>
          <div className="motor-charts">
            {[0, 1, 2, 3].map((m) => (
              <MotorChartCard key={m} motor={m} hist={hist} metric={metric} />
            ))}
          </div>
        </div>
      </div>

      <div className="detail-bottom">
        <div className="field-panel">
          <div className="field-head">
            <span className="field-title">Field view</span>
            <span className="field-meta">
              <span className={`online-pill ${field?.online ? "on" : "off"}`}>
                <span className={`dot ${field?.online ? "on" : "off"}`} />
                {field?.online ? "SSL-VISION LIVE" : "NO VISION"}
              </span>
              <span className="field-legend">
                <span className="swatch blue" /> blue
                <span className="swatch yellow" /> yellow
                <span className="swatch ball" /> ball
              </span>
            </span>
          </div>
          <FieldView field={field} team={config?.team ?? "blue"} highlightId={rid} />
        </div>

        <ControlPanel
          robotId={rid}
          robotName={config?.names?.[rid]}
          robotOnline={online}
        />
      </div>
    </div>
  );
}
