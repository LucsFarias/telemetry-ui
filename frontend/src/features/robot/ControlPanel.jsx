/**
 * ControlPanel.jsx
 * Keyboard-driven manual control for the currently-viewed robot.
 *
 * Wire format (matches ssl-embedded/python/scripts/test.py):
 *   POST /api/control  { id, vx, vy, w, active }
 * The backend accumulates the latest {vx,vy,w} and re-emits it at CONTROL_SEND_HZ
 * as ssl.WrapperMessage{command: CommandList{speed:[Speed{id,vx,vy,w,...}]}}
 * to 224.0.1.99:19901. Not touching the command for 500ms auto-stops the robot.
 *
 * Sign convention (matches Feedback.vx/vy/w already shown in the stat tiles):
 *   W / ArrowUp    -> vx = +speed  (forward)
 *   S / ArrowDown  -> vx = -speed  (backward)
 *   A / ArrowLeft  -> vy = +speed
 *   D / ArrowRight -> vy = -speed
 *   Q              -> w  = +rotSpeed  (counterclockwise)
 *   E              -> w  = -rotSpeed  (clockwise)
 * Multiple keys combine (e.g. W+D = forward-right diagonal). Two keys for the
 * SAME direction (W + ArrowUp) count once, so speed never doubles.
 *
 * Space toggles the control loop:
 *   - When on, the panel POSTs the current velocity as a light heartbeat.
 *     The backend re-emits the latest command at 100Hz, matching test.py.
 *     Releasing every key posts {0,0,0} so the robot decelerates on the pi side.
 *   - When off, a single {0,0,0} stop is sent and the loop pauses.
 * The status pill shows the current state so the user knows what's live.
 */

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, useAuth } from "../../lib/api.js";

const POST_HZ = 10;
const POST_TIMEOUT_MS = 150;

// Speed.kickStrength is the solenoid pulse in ms (firmware: 1000 * max(s, 1) µs).
const KICK_STRENGTH_MIN_MS = 1;
const KICK_STRENGTH_MAX_MS = 7;
// Z / X raise front/chip for this long, then drop them. The firmware kicks
// while the flag is up, the ball is on the IR and the capacitor is above the
// minimum charge, with 500 ms between kicks, so a ~600 ms window gives one kick
// (the capacitor cannot recharge in time for a second). Keep Charge on so the
// capacitor is already full when the pulse arrives.
const KICK_PULSE_MS = 600;

// Keyed by KeyboardEvent.code (physical key), NOT e.key: with e.key, Shift or
// Caps Lock changes the reported character between key-down and key-up, so the
// release never matched and the robot kept moving. e.code is also
// layout-independent (ABNT2 / US).
const AXIS_KEYS = {
  KeyW:       { axis: "vx", dir: +1 },
  ArrowUp:    { axis: "vx", dir: +1 },
  KeyS:       { axis: "vx", dir: -1 },
  ArrowDown:  { axis: "vx", dir: -1 },
  KeyA:       { axis: "vy", dir: +1 },
  ArrowLeft:  { axis: "vy", dir: +1 },
  KeyD:       { axis: "vy", dir: -1 },
  ArrowRight: { axis: "vy", dir: -1 },
  KeyQ:       { axis: "w",  dir: +1 },
  KeyE:       { axis: "w",  dir: -1 },
};

// keyboards / browsers that leave e.code empty
const KEY_FALLBACK = { w: "KeyW", s: "KeyS", a: "KeyA", d: "KeyD", q: "KeyQ", e: "KeyE" };
const keyId = (e) => (AXIS_KEYS[e.code] ? e.code : KEY_FALLBACK[e.key?.toLowerCase()] ?? e.key);

/** POST and report how it went: "ok" | "rejected" (4xx/5xx) | "unreachable". */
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
    // best-effort — the send loop will retry next tick
    return { state: "unreachable", error: "backend unreachable" };
  } finally {
    clearTimeout(timeout);
  }
}

export const ControlPanel = memo(function ControlPanel({ robotId, robotName, robotOnline, locked: lockedProp, lockLabel: lockLabelProp = "GAME ON" }) {
  // Without the team password the backend refuses commands, so lock the panel too.
  const { canAct } = useAuth();
  const locked = lockedProp || !canAct;
  const lockLabel = lockedProp ? lockLabelProp : "TEAM PASSWORD";
  const [speedX, setSpeedX] = useState(1.0);     // m/s (vx magnitude)
  const [speedY, setSpeedY] = useState(1.0);     // m/s (vy magnitude)
  const [rotSpeed, setRotSpeed] = useState(2.0); // rad/s (w magnitude)
  const [kickStrength, setKickStrength] = useState(4); // ms (Speed.kickStrength)
  const [charge, setCharge] = useState(false);       // persistent toggle
  const [dribbler, setDribbler] = useState(false);   // persistent toggle
  const [front, setFront] = useState(false);          // true during a front kick pulse
  const [chip, setChip] = useState(false);            // true during a chip kick pulse
  const kickTimersRef = useRef({ front: null, chip: null });
  const [active, setActive] = useState(false);
  const [pressed, setPressed] = useState(new Set());
  const [link, setLink] = useState({ state: "ok", error: null }); // last POST outcome
  const failStreakRef = useRef(0);

  // refs so the send loop always sees the latest values without re-subscribing
  const activeRef = useRef(active);
  const speedXRef = useRef(speedX);
  const speedYRef = useRef(speedY);
  const rotSpeedRef = useRef(rotSpeed);
  const pressedRef = useRef(pressed);
  const kickStrengthRef = useRef(kickStrength);
  const chargeRef = useRef(charge);
  const dribblerRef = useRef(dribbler);
  const frontRef = useRef(front);
  const chipRef = useRef(chip);
  useEffect(() => { activeRef.current = active; }, [active]);
  useEffect(() => { speedXRef.current = speedX; }, [speedX]);
  useEffect(() => { speedYRef.current = speedY; }, [speedY]);
  useEffect(() => { rotSpeedRef.current = rotSpeed; }, [rotSpeed]);
  useEffect(() => { pressedRef.current = pressed; }, [pressed]);
  useEffect(() => { kickStrengthRef.current = kickStrength; }, [kickStrength]);
  useEffect(() => { chargeRef.current = charge; }, [charge]);
  useEffect(() => { dribblerRef.current = dribbler; }, [dribbler]);
  useEffect(() => { frontRef.current = front; }, [front]);
  useEffect(() => { chipRef.current = chip; }, [chip]);

  const computeVelocity = useCallback(() => {
    // collect distinct directions first so W + ArrowUp doesn't double vx
    const dirs = new Set();
    for (const k of pressedRef.current) {
      const m = AXIS_KEYS[k];
      if (m) dirs.add(`${m.axis}${m.dir}`);
    }
    const axis = (name, mag) => ((dirs.has(`${name}1`) ? 1 : 0) - (dirs.has(`${name}-1`) ? 1 : 0)) * mag;
    return {
      vx: axis("vx", speedXRef.current),
      vy: axis("vy", speedYRef.current),
      w: axis("w", rotSpeedRef.current),
    };
  }, []);

  const sendNow = useCallback((extra = {}) => {
    const v = computeVelocity();
    return postControl({
      id: robotId,
      vx: v.vx,
      vy: v.vy,
      w: v.w,
      active: true,
      charge: chargeRef.current,
      dribbler: dribblerRef.current,
      front: frontRef.current,
      chip: chipRef.current,
      kickStrength: kickStrengthRef.current,
      ...extra,
    }).then((r) => {
      // one lost heartbeat is harmless (backend holds 500 ms); flag only streaks
      failStreakRef.current = r.state === "ok" ? 0 : failStreakRef.current + 1;
      if (r.state === "ok" || failStreakRef.current >= 2) {
        const error = r.error ?? null;
        setLink((prev) => (prev.state === r.state && prev.error === error ? prev : { state: r.state, error }));
      }
      return r;
    });
  }, [computeVelocity, robotId]);

  const toggleFlag = useCallback((key, setter, ref) => {
    const next = !ref.current;
    ref.current = next;
    setter(next);
    setActive(true);
    sendNow({ [key]: next });
  }, [sendNow]);

  // One kick: raise the flag for KICK_PULSE_MS, then drop it. Pressing again
  // during a pulse restarts the window.
  const fireKick = useCallback((key, setter, ref) => {
    const timers = kickTimersRef.current;
    clearTimeout(timers[key]);
    ref.current = true;
    setter(true);
    activeRef.current = true;
    setActive(true);
    sendNow({ [key]: true });
    timers[key] = setTimeout(() => {
      timers[key] = null;
      ref.current = false;
      setter(false);
      if (activeRef.current) sendNow({ [key]: false });
    }, KICK_PULSE_MS);
  }, [sendNow]);

  const cancelKicks = useCallback(() => {
    const timers = kickTimersRef.current;
    for (const key of Object.keys(timers)) {
      clearTimeout(timers[key]);
      timers[key] = null;
    }
    frontRef.current = false;
    chipRef.current = false;
    setFront(false);
    setChip(false);
  }, []);

  // key handlers (global, so the user doesn't have to click the panel first).
  // Ignore keys while typing in an input.
  useEffect(() => {
    const isEditable = (el) => {
      if (!el) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    };

    const down = (e) => {
      if (isEditable(e.target)) return;
      if (locked) return; // controls locked while a match/replay owns the keyboard
      // leave browser shortcuts alone (Ctrl+C copy, Ctrl+D bookmark, Ctrl+Z ...)
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        if (e.repeat) return; // holding Space used to flicker arm/disarm
        const next = !activeRef.current;
        activeRef.current = next;
        setActive(next);
        if (!next) {
          setPressed(new Set());
          cancelKicks();
          postControl({ id: robotId, vx: 0, vy: 0, w: 0, active: false });
        }
        return;
      }

      const k = e.key.toLowerCase();
      // C = toggle charge, F = toggle dribbler, Z = one front kick, X = one chip kick
      if (k === "c") { e.preventDefault(); if (e.repeat) return; toggleFlag("charge", setCharge, chargeRef); return; }
      // dribbler lives on F (D is now strafe-right in WASD)
      if (k === "f") { e.preventDefault(); if (e.repeat) return; toggleFlag("dribbler", setDribbler, dribblerRef); return; }
      if (k === "z") { e.preventDefault(); if (e.repeat) return; fireKick("front", setFront, frontRef); return; }
      if (k === "x") { e.preventDefault(); if (e.repeat) return; fireKick("chip", setChip, chipRef); return; }

      const id = keyId(e);
      if (AXIS_KEYS[id]) {
        e.preventDefault();
        if (e.repeat) return;
        activeRef.current = true;
        setActive(true);
        setPressed((prev) => {
          if (prev.has(id)) return prev;
          const n = new Set(prev);
          n.add(id);
          return n;
        });
      }
    };

    // Key-up is NEVER filtered: releasing an arrow after focus moved into an
    // input (or with a modifier held) must still stop the robot.
    const up = (e) => {
      const id = keyId(e);
      if (AXIS_KEYS[id]) {
        setPressed((prev) => {
          if (!prev.has(id)) return prev;
          const n = new Set(prev);
          n.delete(id);
          return n;
        });
      }
    };

    // release everything if the window/tab loses focus (Alt+Tab while holding
    // an arrow never delivers the key-up)
    const releaseAll = () => setPressed((prev) => (prev.size ? new Set() : prev));
    const onVisibility = () => { if (document.hidden) releaseAll(); };

    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", releaseAll);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", releaseAll);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [locked, robotId, toggleFlag, fireKick, cancelKicks]);

  // push immediately when the pressed set changes (feels instant), then keep
  // pushing at POST_HZ so a held key keeps the robot moving even if a single
  // fetch is lost. Also re-push whenever charge/dribbler/kickStrength change so
  // toggles take effect right away.
  useEffect(() => {
    if (!active || locked) return;
    sendNow();
    const t = setInterval(() => {
      if (activeRef.current && !locked) sendNow();
    }, Math.round(1000 / POST_HZ));
    return () => clearInterval(t);
  }, [active, pressed, charge, dribbler, front, chip, kickStrength, sendNow, locked]);

  // when controls lock, disarm and force-clear this robot's command
  useEffect(() => {
    if (!locked) return;
    setActive(false);
    setPressed(new Set());
    setCharge(false);
    setDribbler(false);
    cancelKicks();
    postControl({ id: robotId, vx: 0, vy: 0, w: 0, charge: false, dribbler: false, front: false, chip: false, active: false });
  }, [locked, robotId, cancelKicks]);

  // on unmount (route change), stop the robot for safety
  useEffect(() => {
    return () => {
      cancelKicks();
      postControl({ id: robotId, vx: 0, vy: 0, w: 0, charge: false, dribbler: false, front: false, chip: false, active: false });
    };
  }, [robotId, cancelKicks]);

  const v = computeVelocity();
  const anyKey = pressed.size > 0;
  const linkBad = active && !locked && link.state !== "ok";
  const statusLabel = locked ? "LOCKED" : linkBad ? (link.state === "rejected" ? "REJECTED" : "NO LINK") : !active ? "IDLE" : anyKey ? "DRIVING" : "ARMED";
  const statusClass = locked ? "locked" : linkBad ? "error" : !active ? "idle" : anyKey ? "driving" : "armed";

  const num = (n) => (n >= 0 ? `+${n.toFixed(2)}` : n.toFixed(2));

  const KeyHint = ({ label, sub, active }) => (
    <span className={`key ${active ? "on" : ""}`}>
      {label}
      {sub ? <span className="key-sub">{sub}</span> : null}
    </span>
  );

  return (
    <div className={`control-panel ${locked ? "locked" : ""}`}>
      {locked ? (
        <div className="control-lock-overlay" title="Robot control is disabled while controls are locked">
          🔒 {lockLabel} — {lockedProp ? "controls locked" : "unlock in the top bar to control"}
        </div>
      ) : null}
      <div className="control-head">
        <span className="field-title">Control</span>
        <span className={`control-pill ${statusClass}`} title={linkBad ? link.error ?? "" : undefined}>{statusLabel}</span>
      </div>

      <div className="control-target">
        driving <b>#{robotId}</b> {robotName ? `— ${robotName}` : ""}
        {!robotOnline ? <span className="control-warn"> (offline)</span> : null}
      </div>
      {linkBad ? <div className="control-error">⚠ commands not reaching the backend: {link.error}</div> : null}

      <div className="control-inputs">
        <label className="control-row">
          <span>Vx speed</span>
          <input
            type="number"
            min={0}
            max={5}
            step={0.1}
            value={speedX}
            onChange={(e) => setSpeedX(Number(e.target.value) || 0)}
          />
          <span className="control-unit">m/s</span>
        </label>
        <label className="control-row">
          <span>Vy speed</span>
          <input
            type="number"
            min={0}
            max={5}
            step={0.1}
            value={speedY}
            onChange={(e) => setSpeedY(Number(e.target.value) || 0)}
          />
          <span className="control-unit">m/s</span>
        </label>
        <label className="control-row">
          <span>Rotation</span>
          <input
            type="number"
            min={0}
            max={10}
            step={0.1}
            value={rotSpeed}
            onChange={(e) => setRotSpeed(Number(e.target.value) || 0)}
          />
          <span className="control-unit">rad/s</span>
        </label>
        <label className="control-row">
          <span>Kick str</span>
          <input
            type="range"
            min={KICK_STRENGTH_MIN_MS}
            max={KICK_STRENGTH_MAX_MS}
            step={0.5}
            value={kickStrength}
            onChange={(e) => setKickStrength(Number(e.target.value))}
            title="Kicker solenoid pulse width (Speed.kickStrength)"
          />
          <span className="control-unit">{kickStrength.toFixed(1)} ms</span>
        </label>
      </div>

      <div className="control-keys">
        <div className="key-cluster">
          <KeyHint label="Q" sub="↺" active={pressed.has("KeyQ")} />
          <KeyHint label="W" sub="↑" active={pressed.has("KeyW") || pressed.has("ArrowUp")} />
          <KeyHint label="E" sub="↻" active={pressed.has("KeyE")} />
          <KeyHint label="A" sub="←" active={pressed.has("KeyA") || pressed.has("ArrowLeft")} />
          <KeyHint label="S" sub="↓" active={pressed.has("KeyS") || pressed.has("ArrowDown")} />
          <KeyHint label="D" sub="→" active={pressed.has("KeyD") || pressed.has("ArrowRight")} />
        </div>
      </div>

      <div className="control-actions">
        <button
          type="button"
          className={`action-btn charge ${charge ? "on" : ""}`}
          onClick={() => toggleFlag("charge", setCharge, chargeRef)}
          title="Toggle capacitor charge (C)"
        >
          <span className="action-key">C</span>
          <span className="action-label">⚡ Charge</span>
          <span className={`action-state ${charge ? "on" : "off"}`}>{charge ? "ON" : "OFF"}</span>
        </button>
        <button
          type="button"
          className={`action-btn dribbler ${dribbler ? "on" : ""}`}
          onClick={() => toggleFlag("dribbler", setDribbler, dribblerRef)}
          title="Toggle dribbler (F)"
        >
          <span className="action-key">F</span>
          <span className="action-label">🌀 Dribbler</span>
          <span className={`action-state ${dribbler ? "on" : "off"}`}>{dribbler ? "ON" : "OFF"}</span>
        </button>
        <button
          type="button"
          className={`action-btn kick ${front ? "on" : ""}`}
          onClick={() => fireKick("front", setFront, frontRef)}
          title="One front kick (Z) — needs the ball on the IR and a charged capacitor"
        >
          <span className="action-key">Z</span>
          <span className="action-label">→ Kick</span>
          <span className={`action-state ${front ? "on" : "off"}`}>{front ? "FIRE" : "READY"}</span>
        </button>
        <button
          type="button"
          className={`action-btn chip ${chip ? "on" : ""}`}
          onClick={() => fireKick("chip", setChip, chipRef)}
          title="One chip kick (X) — needs the ball on the IR and a charged capacitor"
        >
          <span className="action-key">X</span>
          <span className="action-label">↗ Chip</span>
          <span className={`action-state ${chip ? "on" : "off"}`}>{chip ? "FIRE" : "READY"}</span>
        </button>
      </div>

      <div className="control-readout">
        <span>vx <b>{num(v.vx)}</b> m/s</span>
        <span>vy <b>{num(v.vy)}</b> m/s</span>
        <span>w <b>{num(v.w)}</b> rad/s</span>
      </div>

      <div className="control-hint">
        <b>WASD</b> / arrows to move/start · <b>Q E</b> rotate · <b>Space</b> to {active ? "stop sending" : "arm/stop"} ·
        <b> C</b> charge · <b>F</b> dribble ·
        <b> Z</b> front kick · <b>X</b> chip kick (ball on IR + charge on) · fail-safe stop after 500ms silence
      </div>
    </div>
  );
});
