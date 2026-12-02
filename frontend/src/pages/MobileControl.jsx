/**
 * MobileControl.jsx
 * Full-screen, touch-first robot driver for phones: /drive and /drive/:id.
 * Lives outside AppShell so the desktop layout stays untouched.
 *
 * Same wire format and safety rules as ControlPanel.jsx:
 *   POST /api/control { id, vx, vy, w, active, charge, dribbler, front, chip, kickStrength }
 *   - heartbeats only while a stick is held or charge/dribbler/kick is on;
 *     the backend repeats the latest command at 100 Hz and drops it after 500 ms
 *   - releasing everything posts one { active:false } stop
 *   - GAME ON, replay, offline analyzer and missing team password lock it
 *   - tab hidden, robot change and leaving the page all stop the robot
 *
 * Sticks: left = translation (up = +vx forward, left = +vy),
 *         right = rotation (left = +w counterclockwise).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { apiFetch, unlock, useAuth } from "../lib/api.js";
import { useTelemetry } from "../context/TelemetryProvider.jsx";
import { DEFAULT_THRESHOLDS, robotName } from "../lib/defaults.js";

const POST_HZ = 20;
const POST_TIMEOUT_MS = 400; // phone Wi-Fi often exceeds 150 ms; stay under the 500 ms hold
const KICK_PULSE_MS = 600; // one kick (see ControlPanel.jsx)
const DEADZONE = 0.08;
const CURVE = 1.6; // >1 = finer control near the center
const PREFS_KEY = "telemetry-ui.mobile-drive";
const ROBOT_IDS = Array.from({ length: 16 }, (_, i) => i);

const STOP = { vx: 0, vy: 0, w: 0, charge: false, dribbler: false, front: false, chip: false, active: false };

async function postControl(payload) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), POST_TIMEOUT_MS);
  try {
    const res = await apiFetch("/api/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (res.ok) return { state: "ok" };
    let error = `HTTP ${res.status}`;
    try { error = (await res.json()).error ?? error; } catch { /* keep status */ }
    return { state: "rejected", error };
  } catch {
    return { state: "unreachable", error: "backend unreachable" };
  } finally {
    clearTimeout(timeout);
  }
}

function shape(v) {
  const a = Math.abs(v);
  if (a < DEADZONE) return 0;
  return Math.sign(v) * Math.pow((a - DEADZONE) / (1 - DEADZONE), CURVE);
}

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    return {
      maxLin: Number.isFinite(p.maxLin) ? p.maxLin : 1.0,
      maxRot: Number.isFinite(p.maxRot) ? p.maxRot : 3.0,
      kickStrength: Number.isFinite(p.kickStrength) ? p.kickStrength : 4,
    };
  } catch {
    return { maxLin: 1.0, maxRot: 3.0, kickStrength: 4 };
  }
}

/**
 * Touch joystick. `axis` = "both" (circle) or "x" (horizontal slider).
 * Reports normalized x (right +) and y (up +) in -1..1; 0,0 on release.
 */
function Stick({ axis = "both", label, disabled, onMove, onHold }) {
  const baseRef = useRef(null);
  const pointerRef = useRef(null);
  const [knob, setKnob] = useState({ x: 0, y: 0, px: 0, py: 0 });

  const update = (e) => {
    const el = baseRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const radius = (axis === "x" ? r.width : Math.min(r.width, r.height)) / 2 - 28;
    let dx = (e.clientX - (r.left + r.width / 2)) / radius;
    let dy = axis === "x" ? 0 : -(e.clientY - (r.top + r.height / 2)) / radius;
    const m = Math.hypot(dx, dy);
    if (m > 1) { dx /= m; dy /= m; }
    setKnob({ x: dx, y: dy, px: dx * radius, py: -dy * radius });
    onMove(dx, dy);
  };

  const release = (e) => {
    if (pointerRef.current !== e.pointerId) return;
    pointerRef.current = null;
    setKnob({ x: 0, y: 0, px: 0, py: 0 });
    onMove(0, 0);
    onHold(false);
  };

  // parent forced a release (lock, tab hidden)
  useEffect(() => {
    if (!disabled) return;
    pointerRef.current = null;
    setKnob({ x: 0, y: 0, px: 0, py: 0 });
  }, [disabled]);

  return (
    <div
      ref={baseRef}
      className={`mc-stick ${axis === "x" ? "mc-stick-x" : ""} ${knob.x || knob.y ? "held" : ""} ${disabled ? "disabled" : ""}`}
      onPointerDown={(e) => {
        if (disabled || pointerRef.current !== null) return;
        e.preventDefault();
        pointerRef.current = e.pointerId;
        e.currentTarget.setPointerCapture(e.pointerId);
        onHold(true);
        update(e);
      }}
      onPointerMove={(e) => { if (pointerRef.current === e.pointerId) update(e); }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
    >
      <span className="mc-stick-label">{label}</span>
      {axis === "x" ? <span className="mc-stick-arrows">↺ &nbsp; ↻</span> : null}
      <span
        className="mc-knob"
        style={{ transform: `translate(calc(-50% + ${knob.px}px), calc(-50% + ${knob.py}px))` }}
      />
    </div>
  );
}

function UnlockForm() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  return (
    <form
      className="mc-unlock"
      onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        if (await unlock(password)) setPassword("");
        else setError("Senha incorreta");
      }}
    >
      <input
        type="password"
        placeholder="Senha do time"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="current-password"
      />
      <button type="submit">Desbloquear</button>
      {error ? <span className="mc-unlock-error">{error}</span> : null}
    </form>
  );
}

export default function MobileControl() {
  const { id: idParam } = useParams();
  const navigate = useNavigate();
  const { robots, config, gameOn, replay, offlineMode, connected } = useTelemetry();
  const auth = useAuth();

  const robotId = idParam !== undefined && /^\d+$/.test(idParam) ? Number(idParam) : null;
  const data = robotId !== null ? robots[robotId] : null;
  const t = config?.thresholds ?? DEFAULT_THRESHOLDS;

  const modeLock = offlineMode ? "ANÁLISE OFFLINE" : replay?.active ? "REPLAY ATIVO" : gameOn ? "GAME ON" : null;
  const locked = !!modeLock || !auth.canAct || robotId === null;

  const [prefs, setPrefs] = useState(loadPrefs);
  const [showSettings, setShowSettings] = useState(false);
  const [move, setMove] = useState({ x: 0, y: 0 });
  const [rot, setRot] = useState(0);
  const [moveHeld, setMoveHeld] = useState(false);
  const [rotHeld, setRotHeld] = useState(false);
  const [charge, setCharge] = useState(false);
  const [dribbler, setDribbler] = useState(false);
  const [front, setFront] = useState(false);
  const [chip, setChip] = useState(false);
  const [link, setLink] = useState({ state: "ok", error: null });
  const failStreakRef = useRef(0);
  const kickTimersRef = useRef({ front: null, chip: null });

  useEffect(() => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* per-session only */ }
  }, [prefs]);

  // default to the first online robot
  useEffect(() => {
    if (robotId !== null) return;
    const first = Object.values(robots).find((r) => r.online);
    if (first) navigate(`/drive/${first.id}`, { replace: true });
  }, [robotId, robots, navigate]);

  // latest command in a ref so the send loop never re-subscribes
  const cmd = {
    vx: shape(move.y) * prefs.maxLin,
    vy: -shape(move.x) * prefs.maxLin,
    w: -shape(rot) * prefs.maxRot,
  };
  const cmdRef = useRef(cmd);
  cmdRef.current = { ...cmd, charge, dribbler, front, chip, kickStrength: prefs.kickStrength };

  const engaged = moveHeld || rotHeld || charge || dribbler || front || chip;

  const send = useCallback(() => {
    if (robotId === null) return;
    postControl({ id: robotId, active: true, ...cmdRef.current }).then((r) => {
      failStreakRef.current = r.state === "ok" ? 0 : failStreakRef.current + 1;
      if (r.state === "ok" || failStreakRef.current >= 2) {
        setLink((p) => (p.state === r.state && p.error === (r.error ?? null) ? p : { state: r.state, error: r.error ?? null }));
      }
    });
  }, [robotId]);

  const resetAll = useCallback(() => {
    for (const k of Object.keys(kickTimersRef.current)) {
      clearTimeout(kickTimersRef.current[k]);
      kickTimersRef.current[k] = null;
    }
    setMove({ x: 0, y: 0 });
    setRot(0);
    setMoveHeld(false);
    setRotHeld(false);
    setCharge(false);
    setDribbler(false);
    setFront(false);
    setChip(false);
  }, []);

  // heartbeat while engaged; one stop when it ends
  useEffect(() => {
    if (!engaged || locked || robotId === null) return;
    send();
    const timer = setInterval(send, Math.round(1000 / POST_HZ));
    return () => {
      clearInterval(timer);
      postControl({ id: robotId, ...STOP });
    };
  }, [engaged, locked, robotId, send]);

  // push toggles/kicks right away instead of waiting for the next tick
  useEffect(() => {
    if (engaged && !locked) send();
  }, [charge, dribbler, front, chip]); // eslint-disable-line react-hooks/exhaustive-deps

  // lock, robot change or leaving the page: drop everything and stop
  useEffect(() => {
    if (locked) resetAll();
  }, [locked, resetAll]);
  useEffect(() => {
    if (robotId === null) return;
    return () => {
      resetAll();
      postControl({ id: robotId, ...STOP });
    };
  }, [robotId, resetAll]);

  // phone locked / app switched: stop
  useEffect(() => {
    const stop = () => resetAll();
    const onVis = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", stop);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", stop);
      window.removeEventListener("pagehide", stop);
    };
  }, [resetAll]);

  const fireKick = (key, setter) => {
    if (locked) return;
    clearTimeout(kickTimersRef.current[key]);
    setter(true);
    kickTimersRef.current[key] = setTimeout(() => {
      kickTimersRef.current[key] = null;
      setter(false);
    }, KICK_PULSE_MS);
  };

  const emergencyStop = () => {
    resetAll();
    if (robotId !== null) postControl({ id: robotId, ...STOP });
  };

  const linkBad = engaged && !locked && link.state !== "ok";
  const status = locked ? "LOCKED" : linkBad ? (link.state === "rejected" ? "REJECTED" : "NO LINK") : engaged ? "DRIVING" : "READY";
  const statusClass = locked ? "locked" : linkBad ? "error" : engaged ? "driving" : "idle";

  const battery = data?.battery;
  const batteryClass = battery == null ? "" : battery <= t.batteryCritical ? "bad" : battery <= t.batteryWarn ? "warn" : "good";
  const cap = data?.kickLoad;
  const capClass = cap == null ? "" : cap >= t.capacitorOver ? "bad" : cap >= t.kickReady ? "good" : "warn";
  const fmt = (n) => (n >= 0 ? `+${n.toFixed(2)}` : n.toFixed(2));
  const stickDisabled = locked;

  return (
    <div className={`mc ${replay?.active ? "replay-mode" : ""}`}>
      <header className="mc-top">
        <Link to={robotId !== null ? `/robot/${robotId}` : "/"} className="mc-back" aria-label="Voltar ao painel">‹</Link>
        <select
          className="mc-robot"
          value={robotId ?? ""}
          onChange={(e) => navigate(`/drive/${e.target.value}`)}
        >
          {robotId === null ? <option value="">Escolha o robô</option> : null}
          {ROBOT_IDS.map((id) => (
            <option key={id} value={id}>
              {robots[id]?.online ? "● " : "○ "}#{id} {robotName(config?.names, id)}
            </option>
          ))}
        </select>
        <span className={`mc-pill ${statusClass}`} title={linkBad ? link.error ?? "" : undefined}>{status}</span>
        <button type="button" className="mc-gear" onClick={() => setShowSettings((v) => !v)} aria-label="Ajustes">⚙</button>
      </header>

      <div className="mc-stats">
        <span className={data?.online ? "good" : "bad"}>{data?.online ? "ONLINE" : connected ? "OFFLINE" : "SEM SERVIDOR"}</span>
        <span className={batteryClass}>🔋 {battery != null ? `${battery.toFixed(1)} V` : "—"}</span>
        <span className={capClass}>⚡ {cap != null ? `${cap.toFixed(0)} %` : "—"}</span>
        <span className={data?.irBall ? "good" : ""}>● bola {data?.irBall ? "sim" : "não"}</span>
      </div>

      {showSettings ? (
        <div className="mc-settings">
          <label>
            <span>Vel. linear máx.</span>
            <input type="range" min={0.1} max={3} step={0.1} value={prefs.maxLin}
              onChange={(e) => setPrefs((p) => ({ ...p, maxLin: Number(e.target.value) }))} />
            <b>{prefs.maxLin.toFixed(1)} m/s</b>
          </label>
          <label>
            <span>Rotação máx.</span>
            <input type="range" min={0.5} max={10} step={0.5} value={prefs.maxRot}
              onChange={(e) => setPrefs((p) => ({ ...p, maxRot: Number(e.target.value) }))} />
            <b>{prefs.maxRot.toFixed(1)} rad/s</b>
          </label>
          <label>
            <span>Força do chute</span>
            <input type="range" min={1} max={7} step={0.5} value={prefs.kickStrength}
              onChange={(e) => setPrefs((p) => ({ ...p, kickStrength: Number(e.target.value) }))} />
            <b>{prefs.kickStrength.toFixed(1)} ms</b>
          </label>
        </div>
      ) : null}

      {locked ? (
        <div className="mc-lock">
          {robotId === null ? (
            <span>Escolha um robô no topo.</span>
          ) : modeLock ? (
            <span>🔒 {modeLock}: controle bloqueado</span>
          ) : (
            <>
              <span>🔒 Digite a senha do time para controlar</span>
              <UnlockForm />
            </>
          )}
        </div>
      ) : null}
      {linkBad ? <div className="mc-error">⚠ comandos não chegam ao servidor: {link.error}</div> : null}

      <main className="mc-pads">
        <Stick
          label="MOVER"
          disabled={stickDisabled}
          onMove={(x, y) => setMove({ x, y })}
          onHold={setMoveHeld}
        />

        <div className="mc-center">
          <div className="mc-actions">
            <button type="button" className={`mc-btn ${charge ? "on" : ""}`} disabled={locked}
              onClick={() => setCharge((v) => !v)}>⚡<span>Carga</span></button>
            <button type="button" className={`mc-btn ${dribbler ? "on" : ""}`} disabled={locked}
              onClick={() => setDribbler((v) => !v)}>🌀<span>Dribbler</span></button>
            <button type="button" className={`mc-btn kick ${front ? "on" : ""}`} disabled={locked}
              onClick={() => fireKick("front", setFront)}>→<span>Chute</span></button>
            <button type="button" className={`mc-btn kick ${chip ? "on" : ""}`} disabled={locked}
              onClick={() => fireKick("chip", setChip)}>↗<span>Chip</span></button>
          </div>
          <button type="button" className="mc-stop" onClick={emergencyStop}>PARAR</button>
          <div className="mc-readout">
            <span>vx <b>{fmt(cmd.vx)}</b></span>
            <span>vy <b>{fmt(cmd.vy)}</b></span>
            <span>w <b>{fmt(cmd.w)}</b></span>
          </div>
        </div>

        <Stick
          axis="x"
          label="GIRAR"
          disabled={stickDisabled}
          onMove={(x) => setRot(x)}
          onHold={setRotHeld}
        />
      </main>

      <p className="mc-hint">Solte os dois controles para parar. O robô também para sozinho se o celular perder a conexão por 500 ms.</p>
    </div>
  );
}
