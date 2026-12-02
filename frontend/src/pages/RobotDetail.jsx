/**
 * RobotDetail.jsx
 * Per-robot detail: header, enlarged SSL pattern hero, and stat tiles (battery,
 * capacitor charge, IR ball, vx/vy/w) with sparklines from the live history.
 * Phase 4 fills the charts region on the right.
 */

import { useState, useMemo } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useTelemetry, recentHistory } from "../context/TelemetryProvider.jsx";
import { usePageHeader } from "../context/PageHeaderContext.jsx";
import { RobotPattern } from "../features/field/RobotPattern.jsx";
import { StatTile } from "../components/StatTile.jsx";
import { MotorChartCard, buildMetrics } from "../features/robot/MotorChartCard.jsx";
import { BodySpeedCard } from "../features/robot/BodySpeedCard.jsx";
import { OdometryPathCard } from "../features/robot/OdometryPathCard.jsx";
import { FieldView } from "../features/field/FieldView.jsx";
import { ControlPanel } from "../features/robot/ControlPanel.jsx";
import { robotStatus } from "../lib/status.js";
import { batteryColor, capacityColor, capacitorState, CAPACITOR_LABEL, CYAN } from "../lib/colors.js";
import { DEFAULT_THRESHOLDS, DEFAULT_SCALES } from "../lib/defaults.js";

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
const motorIndexes = [0, 1, 2, 3];

function sharedMotorScale(hist, metricKey) {
  const values = hist
    .flatMap((h) => motorIndexes.map((m) => h.r[metricKey]?.[m]))
    .filter((v) => Number.isFinite(v));
  if (values.length < 2) return null;

  let min = Math.min(...values);
  let max = Math.max(...values);
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const pad = (max - min) * 0.1;
  return { min: min - pad, max: max + pad };
}

export default function RobotDetail() {
  const navigate = useNavigate();
  const { id } = useParams();
  const rid = Number(id);
  const { robots, config, getHistory, field, gameOn, replay, offlineMode } = useTelemetry();
  const data = robots[rid];
  const t = config?.thresholds ?? DEFAULT_THRESHOLDS;
  const sc = config?.scales ?? DEFAULT_SCALES;
  const st = robotStatus(data);
  const online = !!(data && data.online);
  const controlsLocked = offlineMode || gameOn || !!replay?.active;
  const controlLockLabel = offlineMode ? "ANALYSIS" : replay?.active ? "REPLAY" : "GAME ON";

  // full-rate history (every feedback packet): 30 s kept, windows by time
  const hist = getHistory(rid);
  const sparkHist = recentHistory(hist, 10_000);
  const chartHist = recentHistory(hist, 20_000);
  const series = (pick) => sparkHist.map((h) => pick(h.r));

  const metrics = buildMetrics(t, sc);
  const [page, setPage] = useState(0);
  const metric = metrics[page];
  const yScale = sharedMotorScale(chartHist, metric.key);
  const prevMetric = () => setPage((p) => (p - 1 + metrics.length) % metrics.length);
  const nextMetric = () => setPage((p) => (p + 1) % metrics.length);

  // The TopBar carries the robot's identity (id, name, status) so every page
  // has the same shape: title on the left, status pills on the right.
  const nameStr = config?.names?.[rid] || `Robot ${rid}`;
  const titleNode = useMemo(
    () => (
      <span className="detail-header-title">
        <RobotPattern id={rid} size={28} />
        <span className="detail-header-name">
          <span className="hero-id">#{rid}</span> — {nameStr}
        </span>
      </span>
    ),
    [rid, nameStr],
  );
  const offlineAgeLabel = !online ? (data ? `last seen ${formatAge(data.ageMs)} ago` : "never seen") : null;
  const rightNode = useMemo(
    () => (
      <>
        <span className={`online-pill ${online ? "on" : "off"}`}>
          <span className={`dot ${online ? "on" : "off"}`} />
          {online ? "ONLINE" : "OFFLINE"}
        </span>
        {offlineAgeLabel ? (
          <span className="detail-age">
            {offlineAgeLabel}
          </span>
        ) : null}
      </>
    ),
    [offlineAgeLabel, online],
  );
  usePageHeader({ title: titleNode, right: rightNode });

  return (
    <div className="detail">
      {/* phones/tablets: the keyboard ControlPanel is useless there, so offer the touch driver */}
      <Link to={`/drive/${rid}`} className="detail-mobile-drive">
        🎮 Controlar #{rid} pelo celular
      </Link>
      <div className="detail-left">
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
              sub={CAPACITOR_LABEL[capacitorState(data.kickLoad, t)]}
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
            <StatTile
              label="Feedback"
              value={<span className={`feedback-state ${online ? "on" : "off"}`}>{online ? "ON" : "OFF"}</span>}
              sub={`#${data.feedbackCount ?? 0} · age ${formatAge(data.ageMs)}${data.feedbackPeriodMs ? ` · ${data.feedbackPeriodMs} ms` : ""}`}
              spark={series((r) => r.feedbackCount ?? 0)}
              sparkColor="#5aa9e6"
            />
            <StatTile
              label="Odometry"
              value={data.odometry?.active ? `${data.odometry.x.toFixed(2)}, ${data.odometry.y.toFixed(2)}` : "OFF"}
              unit={data.odometry?.active ? "m" : undefined}
              sub={data.odometry?.active ? `θ ${((data.odometry.w * 180) / Math.PI).toFixed(1)}°` : "not running"}
              spark={series((r) => (r.odometry?.active ? (r.odometry.w * 180) / Math.PI : 0))}
              sparkColor={CYAN}
            />
            <StatTile
              label="IMU"
              value={<span className={`feedback-state ${data.imu?.active ? "on" : "off"}`}>{data.imu?.active ? "ON" : "OFF"}</span>}
              sub={data.imu?.active ? `${((data.imu.w * 180) / Math.PI).toFixed(1)} °/s` : "heading from wheels"}
              spark={series((r) => (r.imu?.active ? r.imu.w : 0))}
              sparkColor={CYAN}
            />
            <StatTile
              wide
              label="Command"
              value={data.command ? `${data.command.vx.toFixed(2)}, ${data.command.vy.toFixed(2)}, ${data.command.w.toFixed(2)}` : "NONE"}
              unit={data.command ? "vx vy ω" : undefined}
              sub={data.command ? (
                <span className="command-flags" title={`from ${data.command.source} · ${data.command.ageMs} ms ago`}>
                  {[
                    ["kick", data.command.front],
                    ["chip", data.command.chip],
                    ["charge", data.command.charge],
                    ["drib", data.command.dribbler],
                    ["locked", data.command.robotLockedToMove],
                  ].map(([k, on]) => <span key={k} className={`command-flag ${on ? "on" : ""}`}>{k}</span>)}
                  <span>{data.command.source}{data.command.feedbackPeriodMs ? ` · fb ${data.command.feedbackPeriodMs} ms` : ""}</span>
                </span>
              ) : "no PC command in the last 500 ms"}
              spark={series((r) => Math.hypot(r.command?.vx ?? 0, r.command?.vy ?? 0))}
              sparkColor="#e0a92e"
            />
          </div>
        ) : (
          <div className="charts-placeholder"><span className="offline-status muted"><span className="dot off" />NO DATA FOR ROBOT {rid}</span></div>
        )}

        {data ? <BodySpeedCard hist={chartHist} /> : null}
        {data ? <OdometryPathCard key={rid} hist={hist} /> : null}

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
            {motorIndexes.map((m) => (
              <MotorChartCard key={m} motor={m} hist={chartHist} metric={metric} yScale={yScale} />
            ))}
          </div>
        </div>

        <div className="warnings-panel">
          <div className="warnings-head">
            <span className="warnings-title">Warnings</span>
            {data && data.alerts.length > 0 ? (
              <span className={`warnings-count ${st}`}>{data.alerts.length}</span>
            ) : null}
          </div>
          {data && data.alerts.length > 0 ? (
            <ul className="warnings-list">
              {data.alerts.map((a, i) => (
                <li key={i} className={a.level}>
                  <span className="warn-icon">⚠️</span>
                  <span className="warn-msg">{a.message}</span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="warnings-empty">no warnings</div>
          )}
        </div>
      </div>

      <div className="field-panel detail-field-panel">
        <div className="field-head">
          <span className="field-title">Field view</span>
          <span className="field-meta">
            <span className={`online-pill ${field?.online ? "on" : "off"}`}>
              <span className={`dot ${field?.online ? "on" : "off"}`} />
              {field?.online ? (replay?.active ? "VISION REPLAY" : "VISION LIVE") : "NO VISION"}
            </span>
            <span className="field-legend">
              <span className="swatch blue" /> blue
              <span className="swatch yellow" /> yellow
              <span className="swatch ball" /> ball
            </span>
          </span>
        </div>
        <FieldView
          field={field}
          team={config?.team ?? "blue"}
          highlightId={rid}
          ourTeam={config?.team ?? "blue"}
          robotData={robots}
          names={config?.names}
          thresholds={t}
          scales={sc}
          onRobotClick={(id) => navigate(`/robot/${id}`)}
        />
      </div>

      <ControlPanel
        robotId={rid}
        robotName={config?.names?.[rid]}
        robotOnline={online}
        locked={controlsLocked}
        lockLabel={controlLockLabel}
      />
    </div>
  );
}
