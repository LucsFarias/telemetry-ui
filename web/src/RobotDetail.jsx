/**
 * RobotDetail.jsx
 * Per-robot detail: header, enlarged SSL pattern hero, and stat tiles (battery,
 * capacitor charge, IR ball, vx/vy/w) with sparklines from the live history.
 * Phase 4 fills the charts region on the right.
 */

import { useState, useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { usePageHeader } from "./PageHeaderContext.jsx";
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
const motorIndexes = [0, 1, 2, 3];

function motorRiskRows(data, thresholds) {
  if (!data) return [];
  return motorIndexes.map((motor) => {
    const desired = data.desiredSpeed?.[motor] ?? 0;
    const speed = data.speed?.[motor] ?? 0;
    const pwm = data.pwm?.[motor] ?? 0;
    const current = data.current?.[motor] ?? 0;
    const firmware = !!data.stallRisk?.[motor];
    const derived =
      Math.abs(desired) >= thresholds.stallDesiredMin &&
      Math.abs(speed) <= thresholds.stallSpeedMax &&
      Math.abs(pwm) >= thresholds.stallPwmMin;
    return {
      motor,
      desired,
      speed,
      error: data.error?.[motor] ?? desired - speed,
      pwm,
      current,
      firmware,
      derived,
      active: firmware || derived,
    };
  });
}

function sharedMotorScale(hist, metricKey) {
  const values = hist
    .slice(-200)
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
  const { robots, config, getHistory, field } = useTelemetry();
  const data = robots[rid];
  const t = config?.thresholds ?? DEFAULT_THRESHOLDS;
  const sc = config?.scales ?? DEFAULT_SCALES;
  const st = robotStatus(data);
  const online = !!(data && data.online);

  const hist = getHistory(rid);
  const series = (pick) => hist.map((h) => pick(h.r));
  const riskRows = motorRiskRows(data, t);
  const activeRiskCount = riskRows.filter((r) => r.active).length;
  const firmwareThresholds = data?.stallRiskThresholds;

  const metrics = buildMetrics(t, sc);
  const [page, setPage] = useState(0);
  const [safetyOpen, setSafetyOpen] = useState(true);
  const metric = metrics[page];
  const yScale = sharedMotorScale(hist, metric.key);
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
  const rightNode = (
    <>
      <span className={`online-pill ${online ? "on" : "off"}`}>
        <span className={`dot ${online ? "on" : "off"}`} />
        {online ? "ONLINE" : "OFFLINE"}
      </span>
      {!online ? (
        <span className="detail-age">
          {data ? `last seen ${formatAge(data.ageMs)} ago` : "never seen"}
        </span>
      ) : null}
    </>
  );
  usePageHeader({ title: titleNode, right: rightNode });

  return (
    <div className="detail">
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
            <StatTile
              label="🛑 Stall risk"
              value={activeRiskCount}
              sub={activeRiskCount ? "motor(s) flagged" : "clear"}
              color={activeRiskCount ? "#f59e0b" : "#33c46a"}
              spark={series((r) => (r.stallRisk?.some((v) => !!v) ? 1 : 0))}
              sparkColor={activeRiskCount ? "#f59e0b" : "#33c46a"}
              sparkStep
              sparkMin={0}
              sparkMax={1}
            />
            <StatTile
              label="Feedback"
              value={<span className={`feedback-state ${online ? "on" : "off"}`}>{online ? "ON" : "OFF"}</span>}
              sub={`#${data.feedbackCount ?? 0} · age ${formatAge(data.ageMs)}`}
              spark={series((r) => r.feedbackCount ?? 0)}
              sparkColor="#5aa9e6"
            />
          </div>
        ) : (
          <div className="charts-placeholder"><span className="offline-status muted"><span className="dot off" />NO DATA FOR ROBOT {rid}</span></div>
        )}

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
              <MotorChartCard key={m} motor={m} hist={hist} metric={metric} yScale={yScale} />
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
              {field?.online ? "VISION LIVE" : "NO VISION"}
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
        {data ? (
          <div className={`risk-panel ${activeRiskCount ? "warn" : ""}`}>
            <div className="risk-head">
              <span>Motor safety telemetry</span>
              <div className="risk-head-actions">
                <span className={`risk-pill ${activeRiskCount ? "warn" : "ok"}`}>
                  {activeRiskCount ? `🛑 ${activeRiskCount} risk` : "✓ clear"}
                </span>
                <button
                  className="risk-toggle"
                  onClick={() => setSafetyOpen((open) => !open)}
                  aria-expanded={safetyOpen}
                  type="button"
                >
                  {safetyOpen ? "Collapse" : "Expand"}
                </button>
              </div>
            </div>
            {safetyOpen ? (
              <>
                <div className="risk-thresholds">
                  <span title="UI/replay derived desired-speed threshold">UI des ≥ {t.stallDesiredMin} rad/s</span>
                  <span title="UI/replay derived measured-speed threshold">speed ≤ {t.stallSpeedMax} rad/s</span>
                  <span title="UI/replay derived PWM threshold">PWM ≥ {t.stallPwmMin}</span>
                </div>
                {firmwareThresholds ? (
                  <div className="risk-thresholds firmware">
                    <span>FW des ≥ {firmwareThresholds.desiredMin}</span>
                    <span>speed ≤ {firmwareThresholds.speedMax}</span>
                    <span>PWM ≥ {firmwareThresholds.pwmMin}</span>
                  </div>
                ) : null}
                <div className="risk-table">
                  <div className="risk-row head">
                    <span>M</span><span>FW</span><span>UI</span><span>des</span><span>spd</span><span>err</span><span>pwm</span><span>cur raw</span>
                  </div>
                  {riskRows.map((row) => (
                    <div key={row.motor} className={`risk-row ${row.active ? "warn" : ""}`}>
                      <span>M{row.motor + 1}</span>
                      <span className={row.firmware ? "risk-yes" : "risk-no"}>{row.firmware ? "yes" : "no"}</span>
                      <span className={row.derived ? "risk-yes" : "risk-no"}>{row.derived ? "yes" : "no"}</span>
                      <span>{row.desired.toFixed(1)}</span>
                      <span>{row.speed.toFixed(1)}</span>
                      <span>{row.error.toFixed(1)}</span>
                      <span>{row.pwm.toFixed(1)}</span>
                      <span>{row.current.toFixed(1)}</span>
                    </div>
                  ))}
                  <div className="risk-rule">
                    Robot/FW rule: |des| ≥ {firmwareThresholds?.desiredMin ?? t.stallDesiredMin} rad/s + |spd| ≤ {firmwareThresholds?.speedMax ?? t.stallSpeedMax} rad/s + |pwm| ≥ {firmwareThresholds?.pwmMin ?? t.stallPwmMin}.
                  </div>
                  <div className="risk-rule muted">
                    UI rule: |des| ≥ {t.stallDesiredMin} rad/s + |spd| ≤ {t.stallSpeedMax} rad/s + |pwm| ≥ {t.stallPwmMin}.
                  </div>
                </div>
                <div className="risk-note">Current is raw/unverified grounding data; stall risk is telemetry-only.</div>
              </>
            ) : (
              <div className="risk-collapsed-note">
                {activeRiskCount ? "Safety telemetry is collapsed; expand to inspect motors." : "Clear; expand for thresholds and per-motor values."}
              </div>
            )}
          </div>
        ) : null}
      </div>

      <ControlPanel
        robotId={rid}
        robotName={config?.names?.[rid]}
        robotOnline={online}
      />
    </div>
  );
}
