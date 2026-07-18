import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { usePageHeader } from "./PageHeaderContext.jsx";

const HEARTBEAT_MS = 100;
const STORAGE_KEY = "telemetry-ui.testing.v1";

const defaultSteps = [
  { vx: 0.8, vy: 0, w: 0, durationMs: 1000 },
  { vx: 0, vy: 0.8, w: 0, durationMs: 1000 },
  { vx: -0.8, vy: 0, w: 0, durationMs: 1000 },
  { vx: 0, vy: 0, w: 0, durationMs: 500 },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const finite = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const inputValue = (value, fallback) =>
  typeof value === "string" || (typeof value === "number" && Number.isFinite(value))
    ? value
    : fallback;

function loadTestingState() {
  const fallback = {
    robotId: "",
    hasRobotId: false,
    loops: 1,
    steps: defaultSteps,
    recordName: "movement-test",
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (!saved || typeof saved !== "object") return fallback;
    const savedSteps = Array.isArray(saved.steps) && saved.steps.length
      ? saved.steps.map((step) => ({
          vx: inputValue(step?.vx, 0),
          vy: inputValue(step?.vy, 0),
          w: inputValue(step?.w, 0),
          durationMs: inputValue(step?.durationMs, 1000),
        }))
      : defaultSteps;
    const hasRobotId = saved.robotId !== null && saved.robotId !== undefined && saved.robotId !== "";
    return {
      robotId: hasRobotId ? inputValue(saved.robotId, "") : "",
      hasRobotId,
      loops: inputValue(saved.loops, 1),
      steps: savedSteps,
      recordName: typeof saved.recordName === "string" ? saved.recordName : "movement-test",
    };
  } catch (e) {
    console.warn("could not load Testing page values:", e);
    return fallback;
  }
}

async function postControl(payload) {
  const r = await fetch("/api/control", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw new Error(body.error || `control failed (${r.status})`);
  }
}

async function postJson(url, body) {
  const r = await fetch(url, {
    method: "POST",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new Error(data.error || `${url} failed (${r.status})`);
  }
  return r.json().catch(() => ({}));
}

export default function Testing() {
  const { robots, config, gameOn, replay, recording, offlineMode } = useTelemetry();
  const [initialState] = useState(loadTestingState);
  const [robotId, setRobotId] = useState(initialState.robotId);
  const [loops, setLoops] = useState(initialState.loops);
  const [steps, setSteps] = useState(initialState.steps);
  const [running, setRunning] = useState(false);
  const [current, setCurrent] = useState(null);
  const [error, setError] = useState("");
  const [recordName, setRecordName] = useState(initialState.recordName);
  const [runLog, setRunLog] = useState(null);
  const stopRef = useRef(false);
  const autoSelectRobotRef = useRef(!initialState.hasRobotId);
  const locked = offlineMode || gameOn || !!replay?.active;
  const maxRobots = Math.max(1, Math.min(64, Number(config?.maxRobots) || 16));
  const onlineRobotIds = useMemo(
    () => Object.values(robots)
      .filter((robot) => robot?.online)
      .map((robot) => Number(robot.id))
      .filter((id) => Number.isInteger(id) && id >= 0 && id < maxRobots)
      .sort((a, b) => a - b),
    [robots, maxRobots],
  );
  const robotIdNumber = Number(robotId);
  const selectedRobotId = Number.isInteger(robotIdNumber) && robotIdNumber >= 0 && robotIdNumber < maxRobots
    ? robotIdNumber
    : -1;
  const selectedRobotOnline = selectedRobotId >= 0 && !!robots[selectedRobotId]?.online;
  const robotWarning = !onlineRobotIds.length
    ? "No robot online"
    : !selectedRobotOnline
      ? `Robot #${selectedRobotId >= 0 ? selectedRobotId : "?"} offline`
      : "";

  usePageHeader({ title: "Testing" });

  useEffect(() => {
    if (!autoSelectRobotRef.current || !onlineRobotIds.length) return;
    setRobotId(onlineRobotIds[0]);
    autoSelectRobotRef.current = false;
  }, [onlineRobotIds]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        robotId: robotId === "" ? null : robotId,
        loops,
        steps,
        recordName,
      }));
    } catch (e) {
      console.warn("could not save Testing page values:", e);
    }
  }, [robotId, loops, steps, recordName]);

  const stopRobot = useCallback(async () => {
    const id = Number(robotId);
    if (Number.isInteger(id) && id >= 0 && id < 64) {
      await postControl({ id, vx: 0, vy: 0, w: 0, active: false });
    }
    await fetch("/api/control", { method: "DELETE" }).catch(() => {});
  }, [robotId]);

  useEffect(() => () => {
    stopRef.current = true;
    void stopRobot().catch(() => {});
  }, [stopRobot]);

  const updateStep = (idx, key, value) => {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, [key]: value } : s)));
  };

  const addStep = () => setSteps((prev) => [...prev, { vx: 0, vy: 0, w: 0, durationMs: 1000 }]);
  const removeStep = (idx) => setSteps((prev) => prev.filter((_, i) => i !== idx));

  const runScript = async () => {
    if (locked || running) return;
    stopRef.current = false;
    setRunning(true);
    setError("");
    setRunLog(null);
    let startedRecording = false;
    let runError = null;
    try {
      if (!recording.active) {
        const started = await postJson("/api/log/start", { name: recordName.trim() || "movement-test" });
        startedRecording = true;
        setRunLog(started.name || recordName.trim() || "movement-test");
      } else {
        setRunLog(recording.name || "existing recording");
      }

      const rid = Math.max(0, Math.min(maxRobots - 1, Math.round(finite(robotId))));
      const totalLoops = Math.max(1, Math.round(finite(loops, 1)));
      for (let loop = 0; loop < totalLoops && !stopRef.current; loop++) {
        for (let i = 0; i < steps.length && !stopRef.current; i++) {
          const step = steps[i];
          const durationMs = Math.max(0, Math.round(finite(step.durationMs, 0)));
          const payload = {
            id: rid,
            vx: finite(step.vx),
            vy: finite(step.vy),
            w: finite(step.w),
            active: true,
          };
          const endAt = Date.now() + durationMs;
          setCurrent({ loop: loop + 1, step: i + 1, payload, durationMs });
          while (!stopRef.current && Date.now() < endAt) {
            await postControl(payload);
            await sleep(Math.min(HEARTBEAT_MS, Math.max(0, endAt - Date.now())));
          }
        }
      }
    } catch (e) {
      runError = e;
    } finally {
      stopRef.current = true;
      setCurrent(null);
      await stopRobot().catch(() => {});
      if (startedRecording) {
        try {
          await postJson("/api/log/stop");
        } catch (e) {
          runError = runError ?? e;
        }
      }
      setRunLog(null);
      if (runError) setError(runError.message);
      setRunning(false);
    }
  };

  const stopScript = async () => {
    stopRef.current = true;
    await stopRobot().catch((e) => setError(e.message));
  };

  return (
    <div className="testing-page">
      <section className="testing-card">
        <div className="testing-head">
          <div>
            <h2>Movement script</h2>
            <p>Run script starts a recording automatically, sends vx/vy/w heartbeats for each step, and stops the recording at the end. The backend repeats the latest command at 100 Hz and records actual outbound command packets.</p>
          </div>
          {locked ? <span className="testing-lock">controls locked by {offlineMode ? "analysis mode" : replay?.active ? "replay" : "game"}</span> : null}
        </div>

        <div className="testing-toolbar">
          <label className={`testing-robot ${robotWarning ? "needs-attention" : ""}`}>
            <span>
              Robot
              {robotWarning ? <b className="testing-robot-alert" title={robotWarning}>!</b> : null}
            </span>
            <input
              type="number"
              min={0}
              max={maxRobots - 1}
              value={robotId}
              onChange={(e) => {
                autoSelectRobotRef.current = false;
                setRobotId(e.target.value);
              }}
              disabled={running}
              aria-invalid={!!robotWarning}
              title={robotWarning || `Robot #${selectedRobotId} is online`}
            />
          </label>
          <label>
            Loops
            <input type="number" min={1} max={99} value={loops} onChange={(e) => setLoops(e.target.value)} disabled={running} />
          </label>
          <label>
            Log name
            <input type="text" value={recordName} onChange={(e) => setRecordName(e.target.value)} disabled={running || recording.active} />
          </label>
          <button className="btn small" type="button" onClick={addStep} disabled={running}>Add step</button>
          <button className="btn small primary" type="button" onClick={runScript} disabled={running || locked || !steps.length}>Run + record</button>
          <button className="btn small danger" type="button" onClick={stopScript} disabled={!running}>Stop</button>
        </div>

        <div className="testing-steps">
          <div className="testing-step header">
            <span>#</span>
            <span>vx m/s</span>
            <span>vy m/s</span>
            <span>w rad/s</span>
            <span>duration ms</span>
            <span />
          </div>
          {steps.map((step, idx) => (
            <div className={`testing-step ${current?.step === idx + 1 ? "active" : ""}`} key={idx}>
              <span>{idx + 1}</span>
              <input type="number" step={0.1} value={step.vx} onChange={(e) => updateStep(idx, "vx", e.target.value)} disabled={running} />
              <input type="number" step={0.1} value={step.vy} onChange={(e) => updateStep(idx, "vy", e.target.value)} disabled={running} />
              <input type="number" step={0.1} value={step.w} onChange={(e) => updateStep(idx, "w", e.target.value)} disabled={running} />
              <input type="number" min={0} step={100} value={step.durationMs} onChange={(e) => updateStep(idx, "durationMs", e.target.value)} disabled={running} />
              <button className="btn small danger" type="button" onClick={() => removeStep(idx)} disabled={running || steps.length <= 1}>Remove</button>
            </div>
          ))}
        </div>

        {current ? (
          <div className="testing-current">
            loop {current.loop}/{loops} · step {current.step}/{steps.length} ·
            vx {current.payload.vx.toFixed(2)} · vy {current.payload.vy.toFixed(2)} · w {current.payload.w.toFixed(2)}
          </div>
        ) : null}
        {runLog ? <div className="testing-current recording">recording · {runLog}</div> : null}
        {recording.active && !running ? (
          <div className="testing-current recording">existing recording active · {recording.name || "session"} (run script will use it and leave it running)</div>
        ) : null}
        {error ? <div className="log-error">{error}</div> : null}
      </section>
    </div>
  );
}
