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
 *   ArrowUp    -> vx = +speed  (forward)
 *   ArrowDown  -> vx = -speed  (backward)
 *   ArrowLeft  -> vy = +speed
 *   ArrowRight -> vy = -speed
 *   ,          -> w  = +rotSpeed  (counterclockwise; < key)
 *   .          -> w  = -rotSpeed  (clockwise;        > key)
 * Multiple keys combine (e.g. Up+Right = forward-left diagonal).
 *
 * Space toggles the control loop:
 *   - When on, the panel POSTs the current velocity as a light heartbeat.
 *     The backend re-emits the latest command at 100Hz, matching test.py.
 *     Releasing every key posts {0,0,0} so the robot decelerates on the pi side.
 *   - When off, a single {0,0,0} stop is sent and the loop pauses.
 * The status pill shows the current state so the user knows what's live.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useTelemetry } from "./TelemetryProvider.jsx";

const POST_HZ = 10;
const POST_TIMEOUT_MS = 150;

const AXIS_KEYS = {
  ArrowUp:    { axis: "vx", dir: +1 },
  ArrowDown:  { axis: "vx", dir: -1 },
  ArrowLeft:  { axis: "vy", dir: +1 },
  ArrowRight: { axis: "vy", dir: -1 },
  ",":        { axis: "w",  dir: +1 },
  "<":        { axis: "w",  dir: +1 },
  ".":        { axis: "w",  dir: -1 },
  ">":        { axis: "w",  dir: -1 },
};

async function postControl(payload) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), POST_TIMEOUT_MS);
  try {
    await fetch("/api/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch {
    /* best-effort — the send loop will retry next tick */
  } finally {
    clearTimeout(timeout);
  }
}

export function ControlPanel({ robotId, robotName, robotOnline }) {
  const { gameOn } = useTelemetry();
  const [speedX, setSpeedX] = useState(1.0);     // m/s (vx magnitude)
  const [speedY, setSpeedY] = useState(1.0);     // m/s (vy magnitude)
  const [rotSpeed, setRotSpeed] = useState(2.0); // rad/s (w magnitude)
  const [kickStrength, setKickStrength] = useState(0.5); // 0..1 (Speed.kickStrength)
  const [charge, setCharge] = useState(false);       // persistent toggle
  const [dribbler, setDribbler] = useState(false);   // persistent toggle
  const [front, setFront] = useState(false);          // persistent kick flag
  const [chip, setChip] = useState(false);            // persistent chip flag
  const [active, setActive] = useState(false);
  const [pressed, setPressed] = useState(new Set());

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
    const v = { vx: 0, vy: 0, w: 0 };
    for (const k of pressedRef.current) {
      const m = AXIS_KEYS[k];
      if (!m) continue;
      const mag =
        m.axis === "w"  ? rotSpeedRef.current :
        m.axis === "vx" ? speedXRef.current :
                          speedYRef.current;
      v[m.axis] += m.dir * mag;
    }
    return v;
  }, []);

  const sendNow = useCallback((extra = {}) => {
    const v = computeVelocity();
    postControl({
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
    });
  }, [computeVelocity, robotId]);

  const toggleFlag = useCallback((key, setter, ref) => {
    const next = !ref.current;
    ref.current = next;
    setter(next);
    setActive(true);
    sendNow({ [key]: next });
  }, [sendNow]);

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
      if (gameOn) return; // controls locked while a match is in progress

      if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        setActive((prev) => {
          const next = !prev;
          if (!next) {
            postControl({ id: robotId, vx: 0, vy: 0, w: 0, active: false });
          }
          return next;
        });
        return;
      }

      const k = e.key.toLowerCase();
      // C = toggle charge, D = toggle dribbler, Z = front kick flag, X = chip flag
      if (k === "c") { e.preventDefault(); if (e.repeat) return; toggleFlag("charge", setCharge, chargeRef); return; }
      if (k === "d") { e.preventDefault(); if (e.repeat) return; toggleFlag("dribbler", setDribbler, dribblerRef); return; }
      if (k === "z") { e.preventDefault(); if (e.repeat) return; toggleFlag("front", setFront, frontRef); return; }
      if (k === "x") { e.preventDefault(); if (e.repeat) return; toggleFlag("chip", setChip, chipRef); return; }

      if (AXIS_KEYS[e.key]) {
        e.preventDefault();
        if (e.repeat) return;
        setActive(true);
        setPressed((prev) => {
          if (prev.has(e.key)) return prev;
          const n = new Set(prev);
          n.add(e.key);
          return n;
        });
      }
    };

    const up = (e) => {
      if (isEditable(e.target)) return;
      if (AXIS_KEYS[e.key]) {
        setPressed((prev) => {
          if (!prev.has(e.key)) return prev;
          const n = new Set(prev);
          n.delete(e.key);
          return n;
        });
      }
    };

    // release everything if the window loses focus (avoids stuck keys)
    const blur = () => setPressed(new Set());

    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [gameOn, robotId, toggleFlag]);

  // push immediately when the pressed set changes (feels instant), then keep
  // pushing at POST_HZ so a held key keeps the robot moving even if a single
  // fetch is lost. Also re-push whenever charge/dribbler/kickStrength change so
  // toggles take effect right away.
  useEffect(() => {
    if (!active || gameOn) return;
    sendNow();
    const t = setInterval(() => {
      if (activeRef.current && !gameOn) sendNow();
    }, Math.round(1000 / POST_HZ));
    return () => clearInterval(t);
  }, [active, pressed, charge, dribbler, front, chip, kickStrength, sendNow, gameOn]);

  // when the game switches ON, disarm and force-clear this robot's command
  useEffect(() => {
    if (!gameOn) return;
    setActive(false);
    setPressed(new Set());
    setCharge(false);
    setDribbler(false);
    setFront(false);
    setChip(false);
    postControl({ id: robotId, vx: 0, vy: 0, w: 0, charge: false, dribbler: false, front: false, chip: false, active: false });
  }, [gameOn, robotId]);

  // on unmount (route change), stop the robot for safety
  useEffect(() => {
    return () => {
      postControl({ id: robotId, vx: 0, vy: 0, w: 0, charge: false, dribbler: false, front: false, chip: false, active: false });
    };
  }, [robotId]);

  const v = computeVelocity();
  const anyKey = pressed.size > 0;
  const statusLabel = gameOn ? "LOCKED" : !active ? "IDLE" : anyKey ? "DRIVING" : "ARMED";
  const statusClass = gameOn ? "locked" : !active ? "idle" : anyKey ? "driving" : "armed";

  const num = (n) => (n >= 0 ? `+${n.toFixed(2)}` : n.toFixed(2));

  const KeyHint = ({ label, active }) => (
    <span className={`key ${active ? "on" : ""}`}>{label}</span>
  );

  return (
    <div className={`control-panel ${gameOn ? "locked" : ""}`}>
      {gameOn ? (
        <div className="control-lock-overlay" title="Robot control is disabled while the game is on">
          🔒 GAME ON — controls locked
        </div>
      ) : null}
      <div className="control-head">
        <span className="field-title">Control</span>
        <span className={`control-pill ${statusClass}`}>{statusLabel}</span>
      </div>

      <div className="control-target">
        driving <b>#{robotId}</b> {robotName ? `— ${robotName}` : ""}
        {!robotOnline ? <span className="control-warn"> (offline)</span> : null}
      </div>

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
            min={0}
            max={1}
            step={0.05}
            value={kickStrength}
            onChange={(e) => setKickStrength(Number(e.target.value))}
          />
          <span className="control-unit">{Math.round(kickStrength * 100)}%</span>
        </label>
      </div>

      <div className="control-keys">
        <div className="key-cross">
          <KeyHint label="↑" active={pressed.has("ArrowUp")} />
          <KeyHint label="←" active={pressed.has("ArrowLeft")} />
          <KeyHint label="↓" active={pressed.has("ArrowDown")} />
          <KeyHint label="→" active={pressed.has("ArrowRight")} />
        </div>
        <div className="key-rot">
          <KeyHint label="<" active={pressed.has(",") || pressed.has("<")} />
          <KeyHint label=">" active={pressed.has(".") || pressed.has(">")} />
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
          title="Toggle dribbler (D)"
        >
          <span className="action-key">D</span>
          <span className="action-label">🌀 Dribbler</span>
          <span className={`action-state ${dribbler ? "on" : "off"}`}>{dribbler ? "ON" : "OFF"}</span>
        </button>
        <button
          type="button"
          className={`action-btn kick ${front ? "on" : ""}`}
          onClick={() => toggleFlag("front", setFront, frontRef)}
          title="Toggle front kick flag (Z)"
        >
          <span className="action-key">Z</span>
          <span className="action-label">→ Kick</span>
          <span className={`action-state ${front ? "on" : "off"}`}>{front ? "ON" : "OFF"}</span>
        </button>
        <button
          type="button"
          className={`action-btn chip ${chip ? "on" : ""}`}
          onClick={() => toggleFlag("chip", setChip, chipRef)}
          title="Toggle chip flag (X)"
        >
          <span className="action-key">X</span>
          <span className="action-label">↗ Chip</span>
          <span className={`action-state ${chip ? "on" : "off"}`}>{chip ? "ON" : "OFF"}</span>
        </button>
      </div>

      <div className="control-readout">
        <span>vx <b>{num(v.vx)}</b> m/s</span>
        <span>vy <b>{num(v.vy)}</b> m/s</span>
        <span>w <b>{num(v.w)}</b> rad/s</span>
      </div>

      <div className="control-hint">
        arrows to move/start · <b>Space</b> to {active ? "stop sending" : "arm/stop"} ·
        <b> &lt; &gt;</b> rotate · <b>C</b> charge · <b>D</b> dribble ·
        <b> Z</b> front flag · <b>X</b> chip flag · fail-safe stop after 500ms silence
      </div>
    </div>
  );
}
