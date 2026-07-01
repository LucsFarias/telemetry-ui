/**
 * Settings.jsx
 * Reads the current config and lets the user edit it: alert thresholds, display
 * scales/limits, the max robot count (ids 0…max-1), and per-robot names.
 * Saving POSTs to /api/config (backend persists) then reloads the shared config.
 */

import { useEffect, useState } from "react";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { DEFAULT_THRESHOLDS, DEFAULT_SCALES } from "./defaults.js";

const T_FIELDS = [
  ["batteryWarn", "Battery warn (V)"],
  ["batteryCritical", "Battery critical (V)"],
  ["capacityWarn", "Capacity warn (%)"],
  ["capacityCritical", "Capacity critical (%)"],
  ["currentWarn", "Current warn (A)"],
  ["currentCritical", "Current critical (A)"],
];
const S_FIELDS = [
  ["batteryFull", "Battery full (V)"],
  ["batteryEmpty", "Battery empty (V)"],
  ["currentMax", "Current max (A)"],
  ["motorSpeedMax", "Motor speed max (rad/s)"],
  ["bodySpeedMax", "Body speed max (m/s)"],
];

export default function Settings() {
  const { config, reloadConfig } = useTelemetry();
  const [thresholds, setThresholds] = useState(DEFAULT_THRESHOLDS);
  const [scales, setScales] = useState(DEFAULT_SCALES);
  const [maxRobots, setMaxRobots] = useState(16);
  const [names, setNames] = useState({});
  const [status, setStatus] = useState("");

  useEffect(() => {
    if (!config) return;
    setThresholds({ ...DEFAULT_THRESHOLDS, ...config.thresholds });
    setScales({ ...DEFAULT_SCALES, ...config.scales });
    setMaxRobots(config.maxRobots ?? 16);
    setNames({ ...config.names });
  }, [config]);

  const numHandler = (obj, setter, key) => (e) => {
    const v = e.target.value;
    setter({ ...obj, [key]: v === "" ? "" : Number(v) });
  };

  const save = async () => {
    setStatus("saving…");
    try {
      const res = await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ thresholds, scales, maxRobots: Number(maxRobots), names }),
      });
      if (!res.ok) throw new Error("bad response");
      await reloadConfig();
      setStatus("saved ✓");
    } catch {
      setStatus("save failed");
    }
  };

  const count = Math.max(1, Math.min(64, Number(maxRobots) || 1));
  const ids = Array.from({ length: count }, (_, i) => i);

  return (
    <div className="settings">
      <header className="settings-head">
        <h1>Settings</h1>
        <button className="btn" onClick={save}>
          Save
        </button>
        <span className="save-status">{status}</span>
      </header>

      <div className="settings-layout">
        <div className="settings-left">
          <section className="settings-card">
            <h2>Fleet</h2>
            <label className="field">
              <span>Max robots (ids 0…{count - 1})</span>
              <input
                type="number"
                min="1"
                max="64"
                value={maxRobots}
                onChange={(e) => setMaxRobots(e.target.value)}
              />
            </label>
          </section>

          <div className="ts-row">
            <section className="settings-card">
              <h2>Thresholds</h2>
              {T_FIELDS.map(([k, label]) => (
                <label className="field" key={k}>
                  <span>{label}</span>
                  <input type="number" step="0.1" value={thresholds[k]} onChange={numHandler(thresholds, setThresholds, k)} />
                </label>
              ))}
            </section>

            <section className="settings-card">
              <h2>Scales</h2>
              {S_FIELDS.map(([k, label]) => (
                <label className="field" key={k}>
                  <span>{label}</span>
                  <input type="number" step="0.1" value={scales[k]} onChange={numHandler(scales, setScales, k)} />
                </label>
              ))}
            </section>
          </div>
        </div>

        <section className="settings-card names-card">
          <h2>Robot names</h2>
          <div className="names-list">
            {ids.map((id) => (
              <label className="name-field" key={id}>
                <span>#{id} -</span>
                <input
                  type="text"
                  value={names[id] ?? ""}
                  placeholder={`Robot ${id}`}
                  onChange={(e) => setNames({ ...names, [id]: e.target.value })}
                />
              </label>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
