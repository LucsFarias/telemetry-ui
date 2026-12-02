/**
 * MetricsReport.jsx
 * Report for GET /api/log/analysis/:id (backend/testing/metrics.ts, same levels and limits as
 * ssl-embedded docs/metrics.md). Laid out in level order: a summary strip with one tile
 * per level, then Level 0 data, Level 1 wheels, Level 2 body speed, gyro (IMU) and a
 * single Level 3 trajectory with odometry and vision side by side. Key numbers are drawn
 * as gauges over their ok/warn/fail zones; long tables are collapsible.
 */

import { useEffect, useRef, useState } from "react";
import Plotly from "plotly.js-basic-dist-min";
import { PlotlyChart } from "../../components/PlotlyChart.jsx";
import { CYAN, GREEN, YELLOW } from "../../lib/colors.js";

// same table as backend/testing/metrics.ts LIMITS: [ok, warn]
const LIMITS = {
  lost_pct: [0, 2], wheel_ss_pct: [5, 10], wheel_settle_s: [0.2, 0.5], wheel_overshoot_pct: [10, 25],
  wheel_sat_pct: [0, 5], pwm_rest: [2, 5], wheel_asym_pct: [3, 6], sigma_evn: [0.03, 0.06], evn_max_ss: [0.1, 0.2],
  speed_gain_pct: [5, 10], direction_deg: [2, 5], w_gain_pct: [5, 10], pos_rmse: [0.05, 0.1], pos_max: [0.08, 0.15],
  dev_x_pct: [5, 10], dev_y_pct: [5, 10], pos_mean_pct: [2, 5], heading_deg: [3, 8], final_err: [0.05, 0.1],
  per_meter_pct: [2, 5], gyro_bias_dps: [0.05, 0.2], gyro_drift_dpm: [0.5, 2], odom_drift_mm_min: [1, 10],
  wheels_vs_gyro_pct: [3, 8], gyro_vs_cmd_pct: [5, 10],
  odom_vision_rmse: [0.03, 0.06], odom_scale_pct: [2, 5], real_vs_cmd_pct: [5, 10], real_vs_wheels_pct: [3, 8], yaw_dps: [2, 5],
};
const LOW_RATE_HZ = 50;
const PURPLE = "#a970e0";
const RANK = { info: 0, ok: 1, warn: 2, fail: 3 };

export function verdictOf(name, value) {
  if (value == null || !Number.isFinite(value) || !LIMITS[name]) return "info";
  const [ok, warn] = LIMITS[name];
  const v = Math.abs(value);
  return v <= ok + 1e-12 ? "ok" : v <= warn ? "warn" : "fail";
}

/** Worst verdict of a list ("info" entries do not count). */
const worst = (verdicts) => verdicts.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "info");

const ICON = { ok: "✅", warn: "⚠️", fail: "❌", info: "•" };
const WORD = { ok: "good", warn: "attention", fail: "problem", info: "no data" };
const deg = (r) => (r * 180) / Math.PI;
const wrapDeg = (r) => deg(Math.atan2(Math.sin(r), Math.cos(r)));
const maxAbs = (v) => {
  const f = v.filter((x) => x != null && Number.isFinite(x));
  return f.length ? f.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a)) : null;
};
const meanAbs = (v) => {
  const f = v.filter((x) => x != null && Number.isFinite(x));
  return f.length ? f.reduce((a, b) => a + Math.abs(b), 0) / f.length : null;
};

export function fmt(v, digits = 2, unit = "") {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v.toFixed(digits)}${unit}`;
}

// ---------------------------------------------------------------- building blocks

/** Value with a bar over its zones: green up to "ok", yellow up to "warn", red beyond. */
function Gauge({ label, name, value, digits = 2, unit = "", verdict, hint }) {
  const v = verdict ?? verdictOf(name, value);
  const lim = LIMITS[name];
  let marker = null;
  if (lim && value != null && Number.isFinite(value)) {
    const top = Math.max(lim[1] * 2, lim[0] * 2, 1e-9);
    marker = Math.min(100, (Math.abs(value) / top) * 100);
  }
  const okW = lim ? (lim[0] / Math.max(lim[1] * 2, 1e-9)) * 100 : 0;
  const warnW = lim ? ((lim[1] - lim[0]) / Math.max(lim[1] * 2, 1e-9)) * 100 : 0;
  return (
    <div className={`gauge ${v}`} title={hint}>
      <div className="gauge-top">
        <span className="gauge-label">{label}</span>
        <span className="gauge-value">{typeof value === "string" ? value : fmt(value, digits, unit)}</span>
      </div>
      {lim ? (
        <div className="gauge-track">
          <span className="zone ok" style={{ width: `${okW}%` }} />
          <span className="zone warn" style={{ width: `${warnW}%` }} />
          <span className="zone fail" style={{ width: `${100 - okW - warnW}%` }} />
          {marker !== null ? <span className="gauge-marker" style={{ left: `${marker}%` }} /> : null}
        </div>
      ) : <div className={`gauge-flag ${v}`} />}
    </div>
  );
}

function Section({ id, level, title, question, verdict, children }) {
  return (
    <section className={`level-section ${verdict}`} id={id}>
      <header className="level-head">
        <span className="level-num">{level}</span>
        <div className="level-title">
          <h3>{title}</h3>
          <span>{question}</span>
        </div>
        <span className={`level-badge ${verdict}`}>{ICON[verdict]} {WORD[verdict]}</span>
      </header>
      {children}
    </section>
  );
}

function SummaryTile({ target, level, title, verdict, main, sub }) {
  return (
    <a className={`summary-tile ${verdict}`} href={`#${target}`}
      onClick={(e) => { e.preventDefault(); document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>
      <span className="summary-level">{level}</span>
      <span className="summary-title">{title}</span>
      <span className="summary-icon">{ICON[verdict]}</span>
      <span className="summary-main">{main}</span>
      <span className="summary-sub">{sub}</span>
    </a>
  );
}

function cmdLabel(c) {
  return `${c[0].toFixed(2)} ${c[1].toFixed(2)} ${c[2].toFixed(2)}`;
}

// ---------------------------------------------------------------- charts

/** x-y path with equal axes: reference (command integrated) × odometry × vision. */
function PathChart({ series, vision }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !series) return undefined;
    const data = [
      { type: "scatter", mode: "lines", name: "reference (command)", x: series.ref.map((p) => p[0]), y: series.ref.map((p) => p[1]), line: { color: CYAN, width: 1.6, dash: "dot" } },
      { type: "scatter", mode: "lines", name: "odometry", x: series.real.map((p) => p[0]), y: series.real.map((p) => p[1]), line: { color: GREEN, width: 2 } },
      { type: "scatter", mode: "markers", name: "start", x: [0], y: [0], marker: { color: "#d7dae3", size: 7 }, hoverinfo: "skip" },
    ];
    if (vision) {
      data.splice(2, 0, {
        type: "scatter", mode: "lines", name: "vision (real)",
        x: vision.vision.map((p) => p[0]), y: vision.vision.map((p) => p[1]), line: { color: PURPLE, width: 2.2 },
      });
    }
    const layout = {
      autosize: true, height: 340, margin: { l: 40, r: 10, t: 24, b: 34 },
      paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
      font: { color: "#d7dae3", family: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", size: 10 },
      showlegend: true, legend: { orientation: "h", x: 0, y: 1.1 },
      xaxis: { title: { text: "x (m)" }, color: "#7c8194", gridcolor: "rgba(124,129,148,0.22)", zerolinecolor: "rgba(124,129,148,0.22)" },
      yaxis: { title: { text: "y (m)" }, color: "#7c8194", gridcolor: "rgba(124,129,148,0.22)", zerolinecolor: "rgba(124,129,148,0.22)", scaleanchor: "x", scaleratio: 1 },
    };
    Plotly.react(el, data, layout, { displayModeBar: false, responsive: true });
    return () => Plotly.purge(el);
  }, [series, vision]);
  return <div ref={ref} className="plotly-chart" style={{ minHeight: 340 }} />;
}

function OmegaChart({ charts }) {
  const series = [
    { id: "cmd", label: "command", data: charts.cmd.w, x: charts.t, color: CYAN },
    { id: "wheels", label: "wheels", data: charts.measured.w, x: charts.t, color: GREEN },
  ];
  if (charts.gyroW.some((v) => v !== 0)) series.push({ id: "gyro", label: "gyro", data: charts.gyroW, x: charts.t, color: PURPLE });
  return <PlotlyChart series={series} unit="rad/s" height={190} showLegend showSeriesInHover />;
}

function SpeedChart({ charts }) {
  const norm = (o) => o.vx.map((vx, i) => Math.hypot(vx, o.vy[i]));
  return (
    <PlotlyChart
      series={[
        { id: "cmd", label: "‖v‖ command", data: norm(charts.cmd), x: charts.t, color: CYAN },
        { id: "meas", label: "‖v‖ wheels", data: norm(charts.measured), x: charts.t, color: GREEN },
      ]}
      unit="m/s"
      height={190}
      showLegend
      showSeriesInHover
    />
  );
}

function WheelChart({ charts, wheel }) {
  return (
    <PlotlyChart
      series={[
        { id: "desired", label: "target", data: charts.desired[wheel], x: charts.t, color: CYAN },
        { id: "speed", label: "measured", data: charts.speed[wheel], x: charts.t, color: GREEN },
        { id: "pwm", label: "pwm", data: charts.pwm[wheel], x: charts.t, color: YELLOW },
      ]}
      unit="rad/s · pwm"
      height={210}
      showLegend
      showSeriesInHover
    />
  );
}

// ---------------------------------------------------------------- per-level summaries

/** Per-wheel figures over the moving steps (steady-state means, worst transients). */
function wheelSummary(analysis) {
  const w = analysis.wheels;
  return [0, 1, 2, 3].map((k) => {
    const ms = analysis.segments.map((seg, i) => (seg.moving ? w.steps[i][k] : null)).filter((m) => m);
    const judged = ms.filter((m) => m.judged);
    return {
      ss: meanAbs(judged.map((m) => m.ssPct)),
      ssWorst: maxAbs(judged.map((m) => m.ssPct)),
      settle: judged.some((m) => m.settleS == null) ? null : maxAbs(judged.map((m) => m.settleS)),
      unsettled: judged.some((m) => m.settleS == null),
      overshoot: maxAbs(judged.map((m) => m.overshootPct)),
      sat: maxAbs(ms.map((m) => m.satPct)),
      pwm: meanAbs(ms.map((m) => m.pwmMean)),
      asym: w.asymPct[k],
    };
  });
}

export function MetricsReport({ analysis }) {
  const [wheel, setWheel] = useState(0);
  if (!analysis) return null;
  if (analysis.error) return <div className="log-error">{analysis.error}</div>;
  const q = analysis.quality;
  const lowRate = q.rateHz < LOW_RATE_HZ;
  const sc = analysis.sidecar;
  const g = analysis.imu;
  const p = analysis.path;
  const b = analysis.body;
  const w = analysis.wheels;
  const v = analysis.vision;
  const ov = v?.odometryVsVision;
  const hasSteps = !!analysis.segments?.length;
  const moving = (analysis.segments ?? []).filter((s) => s.moving);

  // ---- verdicts per level
  const l0 = worst([q.rateVerdict, q.gapVerdict, verdictOf("lost_pct", q.lostPct), q.odometryActive ? "ok" : "warn"]);
  const wheelsSum = w && moving.length ? wheelSummary(analysis) : [];
  const l1 = wheelsSum.length
    ? worst([
      ...wheelsSum.map((x) => verdictOf("wheel_ss_pct", x.ssWorst)),
      ...wheelsSum.map((x) => verdictOf("wheel_sat_pct", x.sat)),
      ...wheelsSum.map((x) => verdictOf("wheel_asym_pct", x.asym)),
      verdictOf("pwm_rest", w.pwmRest),
      // transients are only judged with fast feedback
      ...(lowRate ? [] : wheelsSum.map((x) => (x.unsettled ? "fail" : verdictOf("wheel_settle_s", x.settle)))),
      ...(lowRate ? [] : wheelsSum.map((x) => verdictOf("wheel_overshoot_pct", x.overshoot))),
    ])
    : "info";
  const bodySteps = (b?.steps ?? []).filter((s, i) => s && analysis.segments[i]?.moving);
  const gainWorst = maxAbs(bodySteps.map((s) => s.gainPct));
  const dirWorst = maxAbs(bodySteps.map((s) => s.dirDeg));
  const wGainWorst = maxAbs(bodySteps.map((s) => s.wGainPct));
  const l2 = b && moving.length
    // σeVn is left out: with step profiles it measures the instant 0 ↔ v jumps, not tracking
    ? worst([verdictOf("evn_max_ss", b.evnMaxSs), verdictOf("speed_gain_pct", gainWorst), verdictOf("direction_deg", dirWorst), verdictOf("w_gain_pct", wGainWorst)])
    : "info";
  const gyroSteps = (g?.steps ?? []).filter((s) => !s.onStand);
  const mean = (vals) => {
    const f = vals.filter((x) => x != null && Number.isFinite(x));
    return f.length ? f.reduce((a, c) => a + c, 0) / f.length : null;
  };
  const wheelsGyro = mean(gyroSteps.map((s) => s.wheelsVsGyroPct));
  const gyroCmd = mean(gyroSteps.map((s) => s.gyroVsCmdPct));
  const lImu = g
    ? worst([verdictOf("gyro_bias_dps", g.biasDps), verdictOf("gyro_drift_dpm", g.driftDpm), verdictOf("wheels_vs_gyro_pct", wheelsGyro), verdictOf("gyro_vs_cmd_pct", gyroCmd)])
    : "info";
  const pathVerdict = (s) => (s ? worst([verdictOf("final_err", s.final), verdictOf("pos_max", s.max), verdictOf("heading_deg", s.headingRmsDeg)]) : "info");
  const l3 = v ? worst([pathVerdict(v.commandVsVision), ov ? verdictOf("odom_vision_rmse", ov.rmse) : "info"]) : pathVerdict(p);

  // Level 3 rows: same metric, one column per source
  const l3Rows = [
    ["position RMSE", "pos_rmse", (s) => s.rmse, 3, " m"],
    ["max error", "pos_max", (s) => s.max, 3, " m"],
    ["final error", "final_err", (s) => s.final, 3, " m"],
    ["final error / length S", "per_meter_pct", (s) => s.perMeterPct, 1, " %"],
    ["max deviation x / size L", "dev_x_pct", (s) => s.devXPct, 1, " %"],
    ["max deviation y / size L", "dev_y_pct", (s) => s.devYPct, 1, " %"],
    ["mean error / size L", "pos_mean_pct", (s) => s.meanPct, 1, " %"],
    ["heading RMS", "heading_deg", (s) => s.headingRmsDeg, 1, "°"],
    ["heading max", "heading_deg", (s) => s.headingMaxDeg, 1, "°"],
    ["heading at the end", "heading_deg", (s) => wrapDeg(s.finalReal[2] - s.finalRef[2]), 1, "°"],
  ];

  return (
    <div className="metrics-report">
      <div className="report-head">
        <span className="report-robot">robot #{analysis.robotId}{analysis.team ? ` · ${analysis.team}` : ""}</span>
        {sc ? <span>{sc.profile} ×{sc.factor}{sc.repetition ? ` · rep ${sc.repetition}` : ""}{sc.feedbackPeriodMs ? ` · fb ${sc.feedbackPeriodMs} ms` : ""}</span> : <span>steps from recorded commands</span>}
        <span className="muted">{analysis.id}</span>
        <a className="btn small subtle" href={`/api/log/metrics-csv/${encodeURIComponent(analysis.id)}?robot=${analysis.robotId}`}>Metrics CSV</a>
      </div>

      {!hasSteps ? <div className="report-note">No commanded steps for this robot in the recording.</div> : null}

      <div className="report-summary">
        <SummaryTile target="lvl-0" level="Level 0" title="Data" verdict={l0}
          main={`${fmt(q.rateHz, 0)} Hz`} sub={`${fmt(q.lostPct, 1)} % lost · gap ${fmt(q.maxGapMs, 0)} ms`} />
        <SummaryTile target="lvl-1" level="Level 1" title="Wheels" verdict={l1}
          main={wheelsSum.length ? `${fmt(meanAbs(wheelsSum.map((x) => x.ss)), 1)} %` : "—"} sub="mean |wheel error| in steady state" />
        <SummaryTile target="lvl-2" level="Level 2" title="Body speed" verdict={l2}
          main={gainWorst != null ? `${fmt(gainWorst, 1)} %` : wGainWorst != null ? `${fmt(wGainWorst, 1)} % ω` : "—"} sub={`worst speed gain · σeVn ${fmt(b?.sigmaEvn, 3)} m/s`} />
        <SummaryTile target="lvl-imu" level="IMU" title="Gyro" verdict={lImu}
          main={g ? `${fmt(g.biasDps, 3)} °/s` : "off"} sub={g ? `bias · wheels×gyro ${fmt(wheelsGyro, 1, " %")}` : "heading from the wheels"} />
        <SummaryTile target="lvl-3" level="Level 3" title="Trajectory" verdict={l3}
          main={v ? `${fmt(v.commandVsVision.final * 100, 1)} cm` : p ? `${fmt(p.final * 100, 1)} cm` : "—"}
          sub={v ? `real final error (vision) · odometry ${fmt(p ? p.final * 100 : null, 1)} cm` : "final error, odometry only (no vision)"} />
      </div>

      <Section id="lvl-0" level="0" title="Data" question="Can the numbers be trusted?" verdict={l0}>
        <div className="gauge-grid">
          <Gauge label="feedback rate" value={`${fmt(q.rateHz, 1)} Hz`} verdict={q.rateVerdict} hint={`${q.samples} samples in ${fmt(q.durationS, 1)} s`} />
          <Gauge label="largest gap" value={`${fmt(q.maxGapMs, 0)} ms`} verdict={q.gapVerdict} />
          <Gauge label="lost packets" name="lost_pct" value={q.lostPct} digits={1} unit=" %" />
          <Gauge label="odometry" value={q.odometryActive ? "active" : "off"} verdict={q.odometryActive ? "ok" : "warn"} />
          <Gauge label="IMU" value={q.imuActive ? "active" : "off"} verdict={q.imuActive ? "ok" : "warn"} />
          <Gauge label="vision" value={v ? `${fmt(v.coveragePct, 0)} % seen` : "none"} verdict={v ? (v.coveragePct >= 95 ? "ok" : v.coveragePct >= 80 ? "warn" : "fail") : "info"}
            hint={v ? `cameras ${(analysis.visionSource?.cameras ?? []).join(", ")}, delay ${fmt(v.lagMs, 0)} ms` : "check Settings → network → vision and the team color"} />
        </div>
      </Section>

      <Section id="lvl-1" level="1" title="Wheels" question="Does each motor follow its speed setpoint (PI)?" verdict={l1}>
        {wheelsSum.length ? (
          <>
            {lowRate ? <p className="report-note">feedback below {LOW_RATE_HZ} Hz: settling and overshoot are coarse and not judged (use 100 Hz feedback)</p> : null}
            <div className="wheel-cards">
              {wheelsSum.map((x, k) => (
                <div key={k} role="button" tabIndex={0} className={`wheel-card ${k === wheel ? "active" : ""}`}
                  onClick={() => setWheel(k)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") setWheel(k); }}>
                  <span className="wheel-name">M{k + 1}</span>
                  <Gauge label="steady error (worst step)" name="wheel_ss_pct" value={x.ssWorst} digits={1} unit=" %" />
                  <Gauge label="settling (worst)" name="wheel_settle_s" value={x.unsettled ? "never" : x.settle} digits={2} unit=" s"
                    verdict={lowRate ? "info" : x.unsettled ? "fail" : undefined} />
                  <Gauge label="overshoot (worst)" name="wheel_overshoot_pct" value={x.overshoot} digits={0} unit=" %" verdict={lowRate ? "info" : undefined} />
                  <Gauge label="PWM saturated" name="wheel_sat_pct" value={x.sat} digits={0} unit=" %" />
                  <Gauge label="± asymmetry" name="wheel_asym_pct" value={x.asym} digits={1} unit=" %" />
                </div>
              ))}
            </div>
            <div className="level-chart">
              <div className="level-chart-head">M{wheel + 1}: target × measured × PWM (click a wheel above)</div>
              {analysis.charts ? <WheelChart charts={analysis.charts} wheel={wheel} /> : null}
            </div>
            <div className="gauge-grid">
              <Gauge label="PWM with the robot stopped" name="pwm_rest" value={w.pwmRest} digits={2} hint="leftover of the PI integral term" />
            </div>
            <details className="report-details">
              <summary>Every step and wheel</summary>
              <table className="report-table">
                <thead><tr><th>step</th><th>command</th><th>wheel</th><th>target</th><th>measured</th><th>error %</th><th>settle s</th><th>overshoot %</th><th>PWM</th><th>sat %</th></tr></thead>
                <tbody>
                  {analysis.segments.map((seg, i) => (seg.moving ? w.steps[i].map((m, k) => (m ? (
                    <tr key={`${i}-${k}`} className={k === 0 ? "group-start" : ""}>
                      <td>{k === 0 ? seg.index + 1 : ""}</td>
                      <td>{k === 0 ? cmdLabel(seg.cmd) : ""}</td>
                      <td>M{k + 1}</td>
                      <td>{fmt(m.target)}</td>
                      <td>{fmt(m.measured)}</td>
                      <td className={m.judged ? verdictOf("wheel_ss_pct", m.ssPct) : "info"}>{m.judged ? fmt(m.ssPct, 1) : "low"}</td>
                      <td className={m.judged ? verdictOf("wheel_settle_s", m.settleS ?? Infinity) : "info"}>{m.judged ? (m.settleS == null ? "no" : fmt(m.settleS)) : "—"}</td>
                      <td className={verdictOf("wheel_overshoot_pct", m.overshootPct)}>{fmt(m.overshootPct, 1)}</td>
                      <td>{fmt(m.pwmMean, 1)}</td>
                      <td className={verdictOf("wheel_sat_pct", m.satPct)}>{fmt(m.satPct, 0)}</td>
                    </tr>
                  ) : null)) : null))}
                </tbody>
              </table>
            </details>
          </>
        ) : <p className="report-note">no moving steps</p>}
      </Section>

      <Section id="lvl-2" level="2" title="Body speed" question="Does the robot as a whole move at the commanded speed and direction? (paper, Table 4)" verdict={l2}>
        {b && moving.length ? (
          <div className="level-split">
            <div className="gauge-col">
              <Gauge label="worst speed gain" name="speed_gain_pct" value={gainWorst} digits={1} unit=" %" />
              <Gauge label="worst direction error" name="direction_deg" value={dirWorst} digits={1} unit="°" />
              <Gauge label="worst ω gain" name="w_gain_pct" value={wGainWorst} digits={1} unit=" %" />
              <Gauge label="σeVn (speed norm error, paper)" value={fmt(b.sigmaEvn, 3, " m/s")} verdict="info"
                hint="with step profiles this is dominated by the instant speed jumps; meaningful for smooth paths (circle, sine)" />
              <Gauge label="eVnmax, steady state" name="evn_max_ss" value={b.evnMaxSs} digits={3} unit=" m/s" />
              <p className="report-note">σVnd {fmt(b.sigmaVnd, 3)} m/s · eVnmax whole run {fmt(b.evnMax, 3)} m/s (step changes) · measured = wheels</p>
            </div>
            <div className="level-chart">
              <div className="level-chart-head">speed norm ‖v‖: command × wheels</div>
              {analysis.charts ? <SpeedChart charts={analysis.charts} /> : null}
              <details className="report-details">
                <summary>Every step</summary>
                <table className="report-table">
                  <thead><tr><th>step</th><th>command</th><th>measured</th><th>gain %</th><th>dir °</th><th>ω %</th></tr></thead>
                  <tbody>
                    {b.steps.map((s, i) => (s && analysis.segments[i]?.moving ? (
                      <tr key={i}>
                        <td>{analysis.segments[i].index + 1}</td>
                        <td>{cmdLabel(s.cmd)}</td>
                        <td>{cmdLabel(s.meas)}</td>
                        <td className={verdictOf("speed_gain_pct", s.gainPct)}>{fmt(s.gainPct, 1)}</td>
                        <td className={verdictOf("direction_deg", s.dirDeg)}>{fmt(s.dirDeg, 1)}</td>
                        <td className={verdictOf("w_gain_pct", s.wGainPct)}>{fmt(s.wGainPct, 1)}</td>
                      </tr>
                    ) : null))}
                  </tbody>
                </table>
              </details>
            </div>
          </div>
        ) : <p className="report-note">no moving steps</p>}
      </Section>

      <Section id="lvl-imu" level="IMU" title="Gyro" question="Is the gyro steady, and does the robot really turn as much as commanded?" verdict={lImu}>
        {g ? (
          <div className="level-split">
            <div className="gauge-col">
              <Gauge label="bias at rest" name="gyro_bias_dps" value={g.biasDps} digits={3} unit=" °/s" hint="dissertation target: below 0.05 °/s" />
              <Gauge label="heading drift at rest" name="gyro_drift_dpm" value={g.driftDpm} digits={2} unit=" °/min" hint="needs ≥ 5 s still: run the rest profile" />
              <Gauge label="odometry drift at rest" name="odom_drift_mm_min" value={g.odomDriftMmMin} digits={1} unit=" mm/min" />
              <Gauge label="wheels ω vs gyro" name="wheels_vs_gyro_pct" value={wheelsGyro} digits={1} unit=" %" hint="on the floor only" />
              <Gauge label="gyro ω vs command" name="gyro_vs_cmd_pct" value={gyroCmd} digits={1} unit=" %" />
              <p className="report-note">noise at rest σ {fmt(g.noiseDps, 3)} °/s · {fmt(g.restS, 1)} s at rest analyzed</p>
              {(g.steps ?? []).some((s) => s.onStand) ? <p className="report-note">robot on the stand: the gyro stays near 0 while the wheels turn, gyro × wheels is not valid</p> : null}
            </div>
            <div className="level-chart">
              <div className="level-chart-head">ω: command × wheels × gyro</div>
              {analysis.charts ? <OmegaChart charts={analysis.charts} /> : null}
            </div>
          </div>
        ) : <p className="report-note">IMU off: heading comes from the wheels only</p>}
      </Section>

      <Section id="lvl-3" level="3" title="Trajectory" question="Did the robot end up where it should? Odometry = what it thinks, vision = what really happened (paper, Table 6)" verdict={l3}>
        {p || v ? (
          <>
            <div className="level-split">
              <div>
                <table className="report-table l3-table">
                  <thead>
                    <tr><th>vs the command</th><th>odometry</th>{v ? <th>vision (real)</th> : null}</tr>
                  </thead>
                  <tbody>
                    {l3Rows.map(([label, name, pick, digits, unit]) => {
                      const o = p ? pick(p) : null;
                      const r = v ? pick(v.commandVsVision) : null;
                      return (
                        <tr key={label}>
                          <td>{label}</td>
                          <td className={verdictOf(name, o)}>{fmt(o, digits, unit)}</td>
                          {v ? <td className={verdictOf(name, r)}>{fmt(r, digits, unit)}</td> : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <p className="report-note">size L {fmt(p?.sizeM ?? v?.commandVsVision.sizeM)} m · length S {fmt(p?.lengthM ?? v?.commandVsVision.lengthM)} m{v ? ` · vision delay ${fmt(v.lagMs, 0)} ms removed` : " · no vision in this recording"}{v?.originDelayMs > 0 ? ` · vision origin ${fmt(v.originDelayMs, 0)} ms after the first step (no vision at t0)` : ""}</p>
              </div>
              <div className="level-chart">
                <div className="level-chart-head">path: reference × odometry{v ? " × vision" : ""}</div>
                {p ? <PathChart series={p.series} vision={v?.series} /> : null}
              </div>
            </div>

            {v ? (
              <div className="level-split">
                <div className="gauge-col">
                  <div className="level-sub">Odometry vs vision: what the calibration fixes</div>
                  {ov ? (
                    <>
                      <Gauge label="odometry position RMSE" name="odom_vision_rmse" value={ov.rmse} digits={3} unit=" m" />
                      <Gauge label="distance scale (odometry / real − 1)" name="odom_scale_pct" value={ov.distanceScalePct} digits={1} unit=" %" />
                      <Gauge label="rotation scale (odometry / real − 1)" name="odom_scale_pct" value={ov.rotationScalePct} digits={1} unit=" %" />
                      <Gauge label="heading at the end" name="heading_deg" value={ov.headingFinalDeg} digits={1} unit="°" />
                      <Gauge label="max heading error (dissertation Table 10)" name="heading_deg" value={ov.headingMaxDeg} digits={1} unit="°" />
                      <p className="report-note">real distance {fmt(ov.travelledM)} m, real rotation {fmt(ov.rotatedDeg, 0)}° · final {fmt(ov.final, 3)} m · max {fmt(ov.max, 3)} m (Table 10)</p>
                    </>
                  ) : <p className="report-note">odometry off on this robot</p>}
                  <Gauge label="σeVn with the real speed (paper)" value={fmt(v.sigmaEvn, 3, " m/s")} verdict="info"
                    hint="with step profiles this is dominated by the instant speed jumps" />
                  <Gauge label="eVnmax real, steady state" name="evn_max_ss" value={v.evnMaxSs} digits={3} unit=" m/s" />
                </div>
                <div>
                  <div className="level-sub">Per step: real speed (vision) × wheels × command</div>
                  <table className="report-table">
                    <thead><tr><th>step</th><th>command</th><th>real</th><th>wheels</th><th>real × wheels</th><th>real × cmd</th><th>dir °</th><th>yaw °/s</th></tr></thead>
                    <tbody>
                      {v.steps.map((s) => (
                        <tr key={s.index}>
                          <td>{s.index + 1}</td>
                          <td>{cmdLabel(s.cmd)}</td>
                          <td>{cmdLabel(s.real)}</td>
                          <td>{cmdLabel(s.wheels)}</td>
                          <td className={verdictOf("real_vs_wheels_pct", s.realVsWheelsPct)}>{fmt(s.realVsWheelsPct, 1, " %")}</td>
                          <td className={verdictOf("real_vs_cmd_pct", s.realVsCmdPct)}>{fmt(s.realVsCmdPct, 1, " %")}</td>
                          <td className={verdictOf("direction_deg", s.dirDeg)}>{fmt(s.dirDeg, 1)}</td>
                          <td className={verdictOf("yaw_dps", s.yawDps)}>{fmt(s.yawDps, 2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="report-note">real × wheels below 0 = slip (the wheels turn more than the robot moves) · yaw = rotation while only translating</p>
                </div>
              </div>
            ) : null}
          </>
        ) : <p className="report-note">odometry off and no vision: no trajectory</p>}
      </Section>
    </div>
  );
}
