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
 *   ArrowLeft  -> vy = -speed  (right)   -- matches "left arrow sends -vy"
 *   ArrowRight -> vy = +speed  (left)
 *   ,          -> w  = +rotSpeed  (counterclockwise; < key)
 *   .          -> w  = -rotSpeed  (clockwise;        > key)
 * Multiple keys combine (e.g. Up+Right = forward-left diagonal).
 *
 * Space toggles the control loop:
 *   - When on, the panel POSTs the current velocity ~30Hz (also on key-change).
 *     Releasing every key posts {0,0,0} so the robot decelerates on the pi side.
 *   - When off, a single {0,0,0} stop is sent and the loop pauses.
 * The status pill shows the current state so the user knows what's live.
 */

import { useCallback, useEffect, useRef, useState } from "react";

const POST_HZ = 30;

const AXIS_KEYS = {
  ArrowUp:    { axis: "vx", dir: +1 },
  ArrowDown:  { axis: "vx", dir: -1 },
  ArrowLeft:  { axis: "vy", dir: -1 },
  ArrowRight: { axis: "vy", dir: +1 },
  ",":        { axis: "w",  dir: +1 },
  "<":        { axis: "w",  dir: +1 },
  ".":        { axis: "w",  dir: -1 },
  ">":        { axis: "w",  dir: -1 },
};

async function postControl(payload) {
  try {
    await fetch("/api/control", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    /* best-effort — the send loop will retry next tick */
  }
}

export function ControlPanel({ robotId, robotName, robotOnline }) {
  const [speed, setSpeed] = useState(1.0);       // m/s (vx / vy magnitude)
  const [rotSpeed, setRotSpeed] = useState(2.0); // rad/s (w magnitude)
  const [active, setActive] = useState(false);
  const [pressed, setPressed] = useState(new Set());

  // refs so the send loop always sees the latest values without re-subscribing
  const activeRef = useRef(active);
  const speedRef = useRef(speed);
  const rotSpeedRef = useRef(rotSpeed);
  const pressedRef = useRef(pressed);
  const focusedRef = useRef(false); // any editable field is focused?
  useEffect(() => { activeRef.current = active; }, [active]);
  useEffect(() => { speedRef.current = speed; }, [speed]);
  useEffect(() => { rotSpeedRef.current = rotSpeed; }, [rotSpeed]);
  useEffect(() => { pressedRef.current = pressed; }, [pressed]);

  const computeVelocity = useCallback(() => {
    const v = { vx: 0, vy: 0, w: 0 };
    for (const k of pressedRef.current) {
      const m = AXIS_KEYS[k];
      if (!m) continue;
      const mag = m.axis === "w" ? rotSpeedRef.current : speedRef.current;
      v[m.axis] += m.dir * mag;
    }
    // if two opposite arrows are held they cancel — send exactly 0
    return v;
  }, []);

  const sendNow = useCallback((extra = {}) => {
    const v = computeVelocity();
    postControl({ id: robotId, vx: v.vx, vy: v.vy, w: v.w, active: true, ...extra });
  }, [computeVelocity, robotId]);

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

      if (AXIS_KEYS[e.key]) {
        e.preventDefault();
        if (e.repeat) return;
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
  }, [robotId]);

  // push immediately when the pressed set changes (feels instant), then keep
  // pushing at POST_HZ so a held key keeps the robot moving even if a single
  // fetch is lost.
  useEffect(() => {
    if (!active) return;
    sendNow();
    const t = setInterval(() => {
      if (activeRef.current) sendNow();
    }, Math.round(1000 / POST_HZ));
    return () => clearInterval(t);
  }, [active, pressed, sendNow]);

  // on unmount (route change), stop the robot for safety
  useEffect(() => {
    return () => {
      postControl({ id: robotId, vx: 0, vy: 0, w: 0, active: false });
    };
  }, [robotId]);

  const v = computeVelocity();
  const anyKey = pressed.size > 0;
  const statusLabel = !active ? "IDLE" : anyKey ? "DRIVING" : "ARMED";
  const statusClass = !active ? "idle" : anyKey ? "driving" : "armed";

  const num = (n) => (n >= 0 ? `+${n.toFixed(2)}` : n.toFixed(2));

  const KeyHint = ({ label, active }) => (
    <span className={`key ${active ? "on" : ""}`}>{label}</span>
  );

  return (
    <div className="control-panel">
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
          <span>Speed</span>
          <input
            type="number"
            min={0}
            max={5}
            step={0.1}
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value) || 0)}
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

      <div className="control-readout">
        <span>vx <b>{num(v.vx)}</b> m/s</span>
        <span>vy <b>{num(v.vy)}</b> m/s</span>
        <span>w <b>{num(v.w)}</b> rad/s</span>
      </div>

      <div className="control-hint">
        <b>Space</b> to {active ? "stop sending" : "start sending"} · arrows to move ·
        <b> &lt; &gt;</b> to rotate · fail-safe stop after 500ms silence
      </div>
    </div>
  );
}
