/**
 * Testing.jsx
 * Movement tests with commanded × real metrics. The backend runs each test (backend/testing/testRunner.ts: warm-up zeros, steps, zero
 * tail, own recording), so timing does not depend on this tab; the page picks the profile,
 * speed factor and repetitions, follows the run and shows the report (MetricsReport.jsx).
 * Results of the session are summarized as mean ± sd per profile and speed.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTelemetry } from "../context/TelemetryProvider.jsx";
import { usePageHeader } from "../context/PageHeaderContext.jsx";
import { BUILTIN_PROFILES } from "../features/benchmark/profiles.js";
import { MetricsReport, fmt, verdictOf } from "../features/benchmark/MetricsReport.jsx";
import { apiFetch } from "../lib/api.js";

const STORAGE_KEY = "telemetry-ui.testing.v2";
const POLL_MS = 200;
const MAX_SPEED = 2; // m/s, refuse profiles above this (path would need clamping)
const MAX_W = 8; // rad/s

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const finite = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/** Profile JSON ({ steps: [{ vx, vy, w, duration (s) }] }, durationMs also accepted) → table steps. */
function profileToSteps(profile) {
  if (!profile || !Array.isArray(profile.steps) || !profile.steps.length) throw new Error("profile has no steps");
  return profile.steps.map((step, i) => {
    const durationMs = step.durationMs ?? (Number.isFinite(Number(step.duration)) ? Number(step.duration) * 1000 : NaN);
    if (!Number.isFinite(Number(durationMs))) throw new Error(`step ${i + 1} has no duration`);
    return { vx: finite(step.vx), vy: finite(step.vy), w: finite(step.w), durationMs: Math.round(Number(durationMs)) };
  });
}

function stepsToProfile(steps, loops, description) {
  return {
    description,
    loops: Math.max(1, Math.round(finite(loops, 1))),
    steps: steps.map((s) => ({ vx: finite(s.vx), vy: finite(s.vy), w: finite(s.w), duration: finite(s.durationMs) / 1000 })),
  };
}

/** Steps actually sent: loops expanded, speeds × factor, durations ÷ factor (same path size). */
function scaledSteps(steps, loops, factor) {
  const one = steps.map((s) => ({
    vx: finite(s.vx) * factor,
    vy: finite(s.vy) * factor,
    w: finite(s.w) * factor,
    durationMs: Math.max(0, Math.round(finite(s.durationMs) / factor)),
  }));
  return Array.from({ length: Math.max(1, Math.round(finite(loops, 1))) }, () => one).flat();
}

function loadState() {
  const fallback = { robotId: "", profile: "square", steps: profileToSteps(BUILTIN_PROFILES.square), loops: 1, factor: 1, reps: 1, fast: true, firmware: "" };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (!saved || typeof saved !== "object") return fallback;
    return {
      robotId: saved.robotId ?? "",
      profile: typeof saved.profile === "string" ? saved.profile : fallback.profile,
      steps: Array.isArray(saved.steps) && saved.steps.length ? saved.steps : fallback.steps,
      loops: saved.loops ?? 1,
      factor: saved.factor ?? 1,
      reps: saved.reps ?? 1,
      fast: saved.fast ?? true,
      firmware: typeof saved.firmware === "string" ? saved.firmware : "",
    };
  } catch {
    return fallback;
  }
}

async function getJson(url, init) {
  const r = await apiFetch(url, init);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `${url} failed (${r.status})`);
  return body;
}

const postJson = (url, body) =>
  getJson(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });

/** Key numbers of one run for the session table. */
function summarize(a) {
  const p = a.path;
  const g = a.imu;
  const gains = (a.body?.steps ?? []).filter((s) => s && s.gainPct != null).map((s) => Math.abs(s.gainPct));
  const valid = (g?.steps ?? []).filter((s) => !s.onStand);
  const avg = (v) => (v.length ? v.reduce((x, y) => x + y, 0) / v.length : null);
  return {
    rate: a.quality?.rateHz ?? null,
    lost: a.quality?.lostPct ?? null,
    final: p ? p.final * 100 : null,
    max: p ? p.max * 100 : null,
    heading: p ? (p.finalReal[2] * 180) / Math.PI : null,
    gain: gains.length ? Math.max(...gains) : null,
    wheelsGyro: avg(valid.map((s) => s.wheelsVsGyroPct).filter((v) => v != null)),
    gyroCmd: avg(valid.map((s) => s.gyroVsCmdPct).filter((v) => v != null)),
    bias: g?.biasDps ?? null,
    // with vision (ground truth)
    realFinal: a.vision ? a.vision.commandVsVision.final * 100 : null,
    odomVision: a.vision?.odometryVsVision ? a.vision.odometryVsVision.rmse * 100 : null,
    odomScale: a.vision?.odometryVsVision?.distanceScalePct ?? null,
    slip: avg((a.vision?.steps ?? []).map((s) => s.realVsWheelsPct).filter((x) => x != null)),
    yaw: avg((a.vision?.steps ?? []).map((s) => s.yawDps).filter((x) => x != null)),
  };
}

const COLUMNS = [
  { key: "rate", label: "Hz", digits: 0 },
  { key: "lost", label: "lost %", digits: 1, limit: "lost_pct" },
  { key: "final", label: "final cm", digits: 1, limit: "final_err", scale: 0.01 },
  { key: "max", label: "max cm", digits: 1, limit: "pos_max", scale: 0.01 },
  { key: "heading", label: "θ final °", digits: 1 },
  { key: "gain", label: "|gain| max %", digits: 1, limit: "speed_gain_pct" },
  { key: "wheelsGyro", label: "wheels×gyro %", digits: 1, limit: "wheels_vs_gyro_pct" },
  { key: "gyroCmd", label: "gyro×cmd %", digits: 1, limit: "gyro_vs_cmd_pct" },
  { key: "bias", label: "bias °/s", digits: 3, limit: "gyro_bias_dps" },
  { key: "realFinal", label: "real final cm", digits: 1, limit: "final_err", scale: 0.01 },
  { key: "odomVision", label: "odom×vision cm", digits: 1, limit: "odom_vision_rmse", scale: 0.01 },
  { key: "odomScale", label: "odom scale %", digits: 1, limit: "odom_scale_pct" },
  { key: "slip", label: "real×wheels %", digits: 1, limit: "real_vs_wheels_pct" },
  { key: "yaw", label: "yaw °/s", digits: 2, limit: "yaw_dps" },
];

/** Coloring of a "current − baseline" cell: lower |error| is better; within the spread is neutral. */
function deltaClass(col, cur, base) {
  if (!col.limit && col.key !== "heading") return "";
  const diff = Math.abs(cur.m) - Math.abs(base.m);
  if (Math.abs(diff) <= Math.max(cur.sd, base.sd)) return "same";
  return diff < 0 ? "ok" : "fail";
}

function meanSd(values) {
  const v = values.filter((x) => x != null && Number.isFinite(x));
  if (!v.length) return null;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
  return { m, sd, n: v.length };
}

export default function Testing() {
  const { robots, config, gameOn, replay, recording, offlineMode } = useTelemetry();
  const [searchParams, setSearchParams] = useSearchParams();
  const [init] = useState(loadState);
  const [robotId, setRobotId] = useState(init.robotId);
  const [profile, setProfile] = useState(init.profile);
  const [steps, setSteps] = useState(init.steps);
  const [loops, setLoops] = useState(init.loops);
  const [factor, setFactor] = useState(init.factor);
  const [reps, setReps] = useState(init.reps);
  const [fast, setFast] = useState(init.fast);
  const [firmware, setFirmware] = useState(init.firmware);
  const [status, setStatus] = useState(null);
  const [running, setRunning] = useState(false);
  const [waiting, setWaiting] = useState(null); // { done, total } between repetitions
  const [error, setError] = useState("");
  const [results, setResults] = useState([]); // session runs
  const [selected, setSelected] = useState(null); // log id shown in the report
  const [analysis, setAnalysis] = useState(null);
  const [baseline, setBaseline] = useState(null);
  const [pastRuns, setPastRuns] = useState(null); // null = panel closed
  const [pastSel, setPastSel] = useState(() => new Set());
  const [loadingPast, setLoadingPast] = useState(false);
  const continueRef = useRef(null);
  const cancelRef = useRef(false);
  const fileRef = useRef(null);
  const autoSelectRef = useRef(init.robotId === "");

  const locked = offlineMode || gameOn || !!replay?.active;
  const maxRobots = Math.max(1, Math.min(64, Number(config?.maxRobots) || 16));
  const onlineIds = useMemo(
    () => Object.values(robots).filter((r) => r?.online).map((r) => Number(r.id)).sort((a, b) => a - b),
    [robots],
  );
  const rid = Number(robotId);
  const robotOk = Number.isInteger(rid) && rid >= 0 && rid < maxRobots;
  const robotOnline = robotOk && !!robots[rid]?.online;
  const f = finite(factor, 1) > 0 ? finite(factor, 1) : 1;
  const sent = useMemo(() => scaledSteps(steps, loops, f), [steps, loops, f]);
  const peakV = Math.max(0, ...sent.map((s) => Math.hypot(s.vx, s.vy)));
  const peakW = Math.max(0, ...sent.map((s) => Math.abs(s.w)));
  const totalS = sent.reduce((a, s) => a + s.durationMs, 0) / 1000;
  const tooFast = peakV > MAX_SPEED + 1e-9 || peakW > MAX_W + 1e-9;

  usePageHeader({ title: "Testing" });

  useEffect(() => {
    if (!autoSelectRef.current || !onlineIds.length) return;
    setRobotId(onlineIds[0]);
    autoSelectRef.current = false;
  }, [onlineIds]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ robotId, profile, steps, loops, factor, reps, fast, firmware }));
    } catch { /* storage unavailable: settings just are not remembered */ }
  }, [robotId, profile, steps, loops, factor, reps, fast, firmware]);

  // report: ?log=<id> (from the Log page) or the selected session run
  const loadAnalysis = useCallback(async (id) => {
    setSelected(id);
    setAnalysis(null);
    try {
      setAnalysis(await getJson(`/api/log/analysis/${encodeURIComponent(id)}`));
    } catch (e) {
      setAnalysis({ error: e.message });
    }
  }, []);

  useEffect(() => {
    const id = searchParams.get("log");
    if (id && id !== selected) void loadAnalysis(id);
  }, [searchParams, selected, loadAnalysis]);

  // reflect a test started elsewhere (other tab / reload)
  useEffect(() => {
    getJson("/api/test/status").then(setStatus).catch(() => {});
  }, []);

  const chooseProfile = (name) => {
    setProfile(name);
    if (BUILTIN_PROFILES[name]) {
      setSteps(profileToSteps(BUILTIN_PROFILES[name]));
      setLoops(BUILTIN_PROFILES[name].loops ?? 1);
    }
  };

  const importProfile = async (file) => {
    if (!file) return;
    setError("");
    try {
      const json = JSON.parse(await file.text());
      setSteps(profileToSteps(json));
      setLoops(Math.max(1, Math.round(finite(json.loops, 1))));
      setProfile(file.name.replace(/\.json$/i, ""));
    } catch (e) {
      setError(`could not import ${file.name}: ${e.message}`);
    }
  };

  const exportProfile = () => {
    const name = (profile || "profile").replace(/[^\w.-]+/g, "_");
    const desc = BUILTIN_PROFILES[profile]?.description ?? `exported from telemetry-ui Testing (${name})`;
    const blob = new Blob([`${JSON.stringify(stepsToProfile(steps, loops, desc), null, 2)}\n`], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const updateStep = (idx, key, value) => {
    setProfile((p) => (BUILTIN_PROFILES[p] ? `${p}-edited` : p));
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, [key]: value } : s)));
  };

  /** One run on the backend; resolves with the final status. */
  const runOnce = async (rep, total) => {
    const fwTag = firmware.trim().replace(/[^\w.-]+/g, "-").slice(0, 32);
    const name = `${profile}_x${f}_r${rid}${fwTag ? `_${fwTag}` : ""}${total > 1 ? `_rep${rep}` : ""}`;
    let st = await postJson("/api/test/run", {
      robotId: rid, steps: sent, name, profile, factor: f, repetition: total > 1 ? rep : undefined,
      feedbackPeriodMs: fast ? 10 : 0, firmware: firmware.trim() || undefined,
    });
    setStatus(st);
    while (st.state === "running") {
      await sleep(POLL_MS);
      st = await getJson("/api/test/status");
      setStatus(st);
    }
    return st;
  };

  const run = async () => {
    if (running || locked || tooFast || !robotOk) return;
    setError("");
    setRunning(true);
    cancelRef.current = false;
    const total = Math.max(1, Math.min(20, Math.round(finite(reps, 1))));
    try {
      for (let rep = 1; rep <= total && !cancelRef.current; rep++) {
        const st = await runOnce(rep, total);
        if (st.logId) {
          const a = await getJson(`/api/log/analysis/${encodeURIComponent(st.logId)}`).catch((e) => ({ error: e.message }));
          setResults((prev) => [...prev, { logId: st.logId, profile, factor: f, rep: total > 1 ? rep : null, state: st.state, summary: a.error ? null : summarize(a) }]);
          setSelected(st.logId);
          setAnalysis(a);
          setSearchParams({}, { replace: true });
        }
        if (st.state !== "done") {
          if (st.error) setError(st.error);
          break;
        }
        if (rep < total && !cancelRef.current) {
          // put the robot back at the start between repetitions
          setWaiting({ done: rep, total });
          const go = await new Promise((resolve) => { continueRef.current = resolve; });
          setWaiting(null);
          if (!go) break;
        }
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setRunning(false);
      setWaiting(null);
    }
  };

  const stop = async () => {
    cancelRef.current = true;
    continueRef.current?.(false);
    await postJson("/api/test/stop").catch((e) => setError(e.message));
  };

  const groups = useMemo(() => {
    const byKey = new Map();
    for (const r of results) {
      if (!r.summary) continue;
      const key = `${r.profile} ×${r.factor}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(r);
    }
    return [...byKey.entries()];
  }, [results]);

  // baseline of the selected robot
  useEffect(() => {
    if (!robotOk) { setBaseline(null); return; }
    getJson(`/api/baseline/${rid}`).then(setBaseline).catch(() => setBaseline(null));
  }, [rid, robotOk]);

  const openPastRuns = async () => {
    try {
      const runs = await getJson("/api/test/runs");
      setPastRuns(runs.filter((r) => r.robotId === rid));
      setPastSel(new Set());
    } catch (e) {
      setError(e.message);
    }
  };

  const addPastRuns = async () => {
    setLoadingPast(true);
    try {
      for (const run of pastRuns.filter((r) => pastSel.has(r.id))) {
        if (results.some((x) => x.logId === run.id)) continue;
        const a = await getJson(`/api/log/analysis/${encodeURIComponent(run.id)}`).catch((e) => ({ error: e.message }));
        setResults((prev) => [...prev, {
          logId: run.id, profile: run.profile, factor: run.factor, rep: run.repetition, state: "done", past: true,
          summary: a.error ? null : summarize(a),
        }]);
      }
      setPastRuns(null);
      setPastSel(new Set());
    } finally {
      setLoadingPast(false);
    }
  };

  const saveAsBaseline = async () => {
    const label = window.prompt(`Label for robot #${rid}'s baseline (firmware, date, conditions):`, baseline?.label ?? "");
    if (label === null) return;
    const out = {};
    for (const [key, list] of groups) {
      out[key] = {};
      for (const c of COLUMNS) {
        const st = meanSd(list.map((x) => x.summary[c.key]));
        if (st) out[key][c.key] = st;
      }
    }
    try {
      setBaseline(await postJson(`/api/baseline/${rid}`, { label, groups: out, logIds: groups.flatMap(([, l]) => l.map((x) => x.logId)) }));
    } catch (e) {
      setError(e.message);
    }
  };

  const progress = status?.state === "running" && status.totalMs ? Math.min(1, status.elapsedMs / status.totalMs) : null;
  const robotWarning = !onlineIds.length ? "No robot online" : !robotOnline ? `Robot #${robotOk ? rid : "?"} offline` : "";

  return (
    <div className="testing-page">
      <section className="testing-card">
        <div className="testing-head">
          <div>
            <h2>Movement test</h2>
            <p>The backend runs the test (1 s of zeros, the steps, 1 s of zeros), records it to its own log and analyzes it: commanded × real metrics, IMU and path. The timing does not depend on this tab.</p>
          </div>
          {locked ? <span className="testing-lock">controls locked by {offlineMode ? "analysis mode" : replay?.active ? "replay" : "game"}</span> : null}
        </div>

        <div className="testing-toolbar">
          <label className={`testing-robot ${robotWarning ? "needs-attention" : ""}`}>
            <span>Robot{robotWarning ? <b className="testing-robot-alert" title={robotWarning}>!</b> : null}</span>
            <input type="number" min={0} max={maxRobots - 1} value={robotId} disabled={running}
              onChange={(e) => { autoSelectRef.current = false; setRobotId(e.target.value); }} />
          </label>
          <label>
            Profile
            <select value={BUILTIN_PROFILES[profile] ? profile : "__custom"} onChange={(e) => chooseProfile(e.target.value)} disabled={running}>
              {Object.keys(BUILTIN_PROFILES).map((name) => <option key={name} value={name}>{name}</option>)}
              {!BUILTIN_PROFILES[profile] ? <option value="__custom">{profile || "custom"}</option> : null}
            </select>
          </label>
          <label title="Multiplies speeds and divides durations: same path, other speed">
            Speed ×
            <input type="number" min={0.1} max={4} step={0.5} value={factor} onChange={(e) => setFactor(e.target.value)} disabled={running} />
          </label>
          <label title="Separate runs, each with its own log; you put the robot back in between">
            Repetitions
            <input type="number" min={1} max={20} value={reps} onChange={(e) => setReps(e.target.value)} disabled={running} />
          </label>
          <label title="Firmware/branch flashed on the robot (goes into the recording name and its metadata)">
            Firmware
            <input type="text" size={12} placeholder="ex.: feedforward" value={firmware} onChange={(e) => setFirmware(e.target.value)} disabled={running} />
          </label>
          <label className="testing-check" title="Ask the robot for 100 Hz feedback (feedbackPeriodMs = 10)">
            <input type="checkbox" checked={fast} onChange={(e) => setFast(e.target.checked)} disabled={running} />
            100 Hz feedback
          </label>
          <input ref={fileRef} type="file" accept=".json,application/json" hidden
            onChange={(e) => { void importProfile(e.target.files?.[0]); e.target.value = ""; }} />
          <button className="btn small" type="button" onClick={() => fileRef.current?.click()} disabled={running}>Import</button>
          <button className="btn small" type="button" onClick={exportProfile}>Export</button>
          <button className="btn small primary" type="button" onClick={run}
            disabled={running || locked || tooFast || !robotOk || recording.active}
            title={recording.active ? "Stop the current recording first: each test gets its own log" : undefined}>
            Run
          </button>
          <button className="btn small danger" type="button" onClick={stop} disabled={!running && status?.state !== "running"}>Stop</button>
        </div>

        <div className="testing-current">
          {BUILTIN_PROFILES[profile]?.description ?? "custom steps"} · {sent.length} steps, {fmt(totalS + 2, 1)} s with warm-up and tail
          · peak {fmt(peakV)} m/s, {fmt(peakW)} rad/s
          {tooFast ? <b className="testing-warn"> · above {MAX_SPEED} m/s / {MAX_W} rad/s: lower Speed ×</b> : null}
        </div>
        {recording.active && !running ? (
          <div className="testing-current recording">a recording is active ({recording.name || "session"}): stop it on the Log page before running a test</div>
        ) : null}

        {status?.state === "running" ? (
          <div className="testing-progress">
            <div className="testing-progress-bar" style={{ width: `${(progress ?? 0) * 100}%` }} />
            <span>
              {status.profile} ×{status.factor}{status.repetition ? ` · rep ${status.repetition}` : ""} · {status.phase}
              {status.phase === "step" ? ` ${status.stepIndex + 1}/${status.stepCount}` : ""}
              {status.command ? ` · vx ${fmt(status.command.vx)} vy ${fmt(status.command.vy)} w ${fmt(status.command.w)}` : ""}
              · {fmt(status.elapsedMs / 1000, 1)} / {fmt(status.totalMs / 1000, 1)} s
            </span>
          </div>
        ) : null}

        {waiting ? (
          <div className="testing-wait">
            <span>Repetition {waiting.done} of {waiting.total} done. Put the robot back at the start, keep it still for 2–3 s, then continue.</span>
            <button className="btn small primary" type="button" onClick={() => continueRef.current?.(true)}>Continue</button>
            <button className="btn small" type="button" onClick={() => continueRef.current?.(false)}>Finish here</button>
          </div>
        ) : null}
        {error ? <div className="log-error">{error}</div> : null}

        <details className="testing-steps-details">
          <summary>Steps ({steps.length}, as in the profile, before Speed ×)</summary>
          <div className="testing-steps">
            <div className="testing-step header">
              <span>#</span><span>vx m/s</span><span>vy m/s</span><span>w rad/s</span><span>duration ms</span><span />
            </div>
            {steps.map((step, idx) => (
              <div className={`testing-step ${status?.state === "running" && status.phase === "step" && status.stepIndex % steps.length === idx ? "active" : ""}`} key={idx}>
                <span>{idx + 1}</span>
                <input type="number" step={0.1} value={step.vx} onChange={(e) => updateStep(idx, "vx", e.target.value)} disabled={running} />
                <input type="number" step={0.1} value={step.vy} onChange={(e) => updateStep(idx, "vy", e.target.value)} disabled={running} />
                <input type="number" step={0.1} value={step.w} onChange={(e) => updateStep(idx, "w", e.target.value)} disabled={running} />
                <input type="number" min={0} step={100} value={step.durationMs} onChange={(e) => updateStep(idx, "durationMs", e.target.value)} disabled={running} />
                <button className="btn small danger" type="button" onClick={() => setSteps((p) => p.filter((_, i) => i !== idx))} disabled={running || steps.length <= 1}>Remove</button>
              </div>
            ))}
            <button className="btn small" type="button" disabled={running}
              onClick={() => setSteps((p) => [...p, { vx: 0, vy: 0, w: 0, durationMs: 1000 }])}>Add step</button>
          </div>
        </details>
      </section>

      <section className="testing-card">
        <div className="testing-head">
          <div>
            <h2>Session and baseline</h2>
            <p>
              Runs of this session plus any past runs you load, with mean ± sd per profile and speed.
              {baseline
                ? ` Baseline of robot #${baseline.robotId}: "${baseline.label || "no label"}", saved ${new Date(baseline.savedAt).toLocaleString()} (${Object.keys(baseline.groups).length} groups). Δ is green when the error got smaller than the spread, red when larger.`
                : robotOk ? ` Robot #${rid} has no baseline yet.` : ""}
            </p>
          </div>
        </div>
        <div className="testing-toolbar">
          <button className="btn small" type="button" onClick={openPastRuns} disabled={!robotOk}>Load past runs…</button>
          <button className="btn small" type="button" onClick={saveAsBaseline} disabled={!groups.length || !robotOk}
            title="Save the mean ± sd of every group below as this robot's baseline">Save as baseline</button>
          {results.length ? <button className="btn small subtle" type="button" onClick={() => setResults([])} disabled={running}>Clear table</button> : null}
        </div>

        {pastRuns ? (
          <div className="testing-past">
            <div className="report-note">Recorded test runs of robot #{rid} (newest first). Pick the ones to add to the table.</div>
            {pastRuns.length ? (
              <div className="testing-past-list">
                {pastRuns.map((r) => (
                  <label key={r.id}>
                    <input type="checkbox" checked={pastSel.has(r.id)}
                      onChange={(e) => setPastSel((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(r.id); else next.delete(r.id);
                        return next;
                      })} />
                    {new Date(r.createdAt).toLocaleString()} · {r.profile} ×{r.factor}{r.repetition ? ` · rep ${r.repetition}` : ""}{r.feedbackPeriodMs ? ` · ${r.feedbackPeriodMs} ms` : ""}{r.firmware ? ` · ${r.firmware}` : ""}
                  </label>
                ))}
              </div>
            ) : <div className="report-note">no recorded test runs for this robot</div>}
            <div className="testing-toolbar">
              <button className="btn small primary" type="button" onClick={addPastRuns} disabled={!pastSel.size || loadingPast}>
                {loadingPast ? "Analyzing…" : `Add ${pastSel.size || ""}`}
              </button>
              <button className="btn small" type="button" onClick={() => setPastSel(new Set(pastRuns.filter((r) => !results.some((x) => x.logId === r.id)).map((r) => r.id)))}>Select all</button>
              <button className="btn small subtle" type="button" onClick={() => { setPastRuns(null); setPastSel(new Set()); }}>Close</button>
            </div>
          </div>
        ) : null}

        {results.length ? (
          <table className="report-table session-table">
            <thead>
              <tr><th>run</th>{COLUMNS.map((c) => <th key={c.key}>{c.label}</th>)}<th /></tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.logId} className={r.logId === selected ? "selected" : ""}>
                  <td>{r.profile} ×{r.factor}{r.rep ? ` · ${r.rep}` : ""}{r.state !== "done" ? ` (${r.state})` : ""}{r.past ? " · past" : ""}</td>
                  {COLUMNS.map((c) => {
                    const v = r.summary?.[c.key];
                    return <td key={c.key} className={c.limit ? verdictOf(c.limit, v == null ? v : v * (c.scale ?? 1)) : ""}>{fmt(v, c.digits)}</td>;
                  })}
                  <td>
                    <button className="btn small" type="button"
                      onClick={() => { setSearchParams({}, { replace: true }); void loadAnalysis(r.logId); }}>Report</button>
                  </td>
                </tr>
              ))}
              {groups.map(([key, list]) => {
                const stats = Object.fromEntries(COLUMNS.map((c) => [c.key, meanSd(list.map((x) => x.summary[c.key]))]));
                const base = baseline?.groups?.[key];
                return [
                  <tr key={`g-${key}`} className="group-row">
                    <td>{key} · mean ± sd (n={list.length})</td>
                    {COLUMNS.map((c) => {
                      const s = stats[c.key];
                      return <td key={c.key}>{s ? `${s.m.toFixed(c.digits)} ± ${s.sd.toFixed(c.digits)}` : "—"}</td>;
                    })}
                    <td />
                  </tr>,
                  base ? (
                    <tr key={`b-${key}`} className="baseline-row">
                      <td>baseline (n={Math.max(0, ...Object.values(base).map((b) => b.n))})</td>
                      {COLUMNS.map((c) => {
                        const b = base[c.key];
                        return <td key={c.key}>{b ? `${b.m.toFixed(c.digits)} ± ${b.sd.toFixed(c.digits)}` : "—"}</td>;
                      })}
                      <td />
                    </tr>
                  ) : null,
                  base ? (
                    <tr key={`d-${key}`} className="delta-row">
                      <td>Δ vs baseline</td>
                      {COLUMNS.map((c) => {
                        const s = stats[c.key];
                        const b = base[c.key];
                        if (!s || !b) return <td key={c.key}>—</td>;
                        const d = s.m - b.m;
                        return <td key={c.key} className={deltaClass(c, s, b)}>{d >= 0 ? "+" : ""}{d.toFixed(c.digits)}</td>;
                      })}
                      <td />
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
          </table>
        ) : <div className="report-note">No runs yet: run a test or load past runs.</div>}
      </section>

      {selected ? (
        <section className="testing-card">
          <h2>Report</h2>
          {analysis ? <MetricsReport analysis={analysis} /> : <div className="report-note">analyzing…</div>}
        </section>
      ) : null}
    </div>
  );
}
