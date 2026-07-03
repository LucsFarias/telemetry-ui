/**
 * Settings.jsx
 * Reads the current config and lets the user edit it: alert thresholds, display
 * scales/limits, the max robot count (ids 0…max-1), per-robot names, and the
 * network endpoints (multicast groups + ports for telemetry, vision, control).
 * Saving POSTs to /api/config (backend persists) then reloads the shared config.
 * Network endpoint changes take effect live (backend re-binds receivers/sender);
 * HTTP port changes require a process restart.
 */

import { useEffect, useState } from "react";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { usePageHeader } from "./PageHeaderContext.jsx";
import { DEFAULT_THRESHOLDS, DEFAULT_SCALES } from "./defaults.js";

const T_FIELDS = [
  ["batteryWarn", "Battery warn (V)"],
  ["batteryCritical", "Battery critical (V)"],
  ["currentWarn", "Current warn (A)"],
  ["currentCritical", "Current critical (A)"],
  ["stallDesiredMin", "Stall desired min (rad/s)"],
  ["stallSpeedMax", "Stall speed max (rad/s)"],
  ["stallPwmMin", "Stall PWM min"],
  ["capacityWarn", "Capacity warn (%)"],
  ["capacityCritical", "Capacity critical (%)"],
];
const S_FIELDS = [
  ["batteryFull", "Battery full (V)"],
  ["batteryEmpty", "Battery empty (V)"],
  ["currentMax", "Current max (A)"],
  ["motorSpeedMax", "Motor speed max (rad/s)"],
  ["bodySpeedMax", "Body speed max (m/s)"],
];

const NET_ROWS = [
  ["telemetry", "Robot telemetry in (multicast)"],
  ["vision", "SSL-Vision in (multicast)"],
  ["gameController", "SSL Game-Controller in (multicast)"],
  ["control", "Command out (multicast)"],
  ["replayVision", "Replay SSL-Vision out (multicast)"],
  ["replayGameController", "Replay Game-Controller out (multicast)"],
];

const DEFAULT_NETWORK = {
  telemetry:      { group: "224.0.1.99", port: 19903 },
  vision:         { group: "224.5.23.2", port: 10006 },
  gameController: { group: "224.5.23.1", port: 10003 },
  control:        { group: "224.0.1.99", port: 19901 },
  replayVision:   { group: "224.5.23.2", port: 11006 },
  replayGameController: { group: "224.5.23.1", port: 11003 },
  httpPort: 8080,
};

export default function Settings() {
  const { config, reloadConfig } = useTelemetry();
  const [thresholds, setThresholds] = useState(DEFAULT_THRESHOLDS);
  const [scales, setScales] = useState(DEFAULT_SCALES);
  const [maxRobots, setMaxRobots] = useState(16);
  const [names, setNames] = useState({});
  const [network, setNetwork] = useState(DEFAULT_NETWORK);
  const [replayBroadcast, setReplayBroadcast] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    if (!config) return;
    setThresholds({ ...DEFAULT_THRESHOLDS, ...config.thresholds });
    setScales({ ...DEFAULT_SCALES, ...config.scales });
    setMaxRobots(config.maxRobots ?? 16);
    setNames({ ...config.names });
    setNetwork({ ...DEFAULT_NETWORK, ...(config.network ?? {}) });
    setReplayBroadcast(!!config.replayBroadcast);
  }, [config]);

  const numHandler = (obj, setter, key) => (e) => {
    const v = e.target.value;
    setter({ ...obj, [key]: v === "" ? "" : Number(v) });
  };

  const setEndpoint = (which, field, value) =>
    setNetwork((n) => ({
      ...n,
      [which]: { ...n[which], [field]: field === "port" ? (value === "" ? "" : Number(value)) : value },
    }));

  const save = async () => {
    setStatus("saving…");
    try {
      const res = await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          thresholds,
          scales,
          maxRobots: Number(maxRobots),
          names,
          replayBroadcast,
          network: {
            telemetry:      { group: network.telemetry.group,      port: Number(network.telemetry.port)      || 0 },
            vision:         { group: network.vision.group,         port: Number(network.vision.port)         || 0 },
            gameController: { group: network.gameController.group, port: Number(network.gameController.port) || 0 },
            control:        { group: network.control.group,        port: Number(network.control.port)        || 0 },
            replayVision:   { group: network.replayVision.group,   port: Number(network.replayVision.port)   || 0 },
            replayGameController: { group: network.replayGameController.group, port: Number(network.replayGameController.port) || 0 },
            httpPort:  Number(network.httpPort) || 0,
          },
        }),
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

  usePageHeader({
    title: "Settings",
    subtitle: status ? <span className="save-status">{status}</span> : "thresholds, scales, network & fleet naming",
    right: (
      <button className="btn" onClick={save}>
        Save
      </button>
    ),
  });

  return (
    <div className="settings">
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

          <section className="settings-card">
            <h2>Network</h2>
            <p className="settings-hint">
              Multicast endpoint changes apply live (backend re-binds). HTTP port
              change requires a process restart. Replay output is separate from
              official live ports and only sends while a log replay is playing.
            </p>
            <label className="field replay-toggle">
              <span>Enable replay network output</span>
              <input
                type="checkbox"
                checked={replayBroadcast}
                onChange={(e) => setReplayBroadcast(e.target.checked)}
              />
            </label>
            {NET_ROWS.map(([key, label]) => (
              <div className="net-row" key={key}>
                <span className="net-label">{label}</span>
                <input
                  className="net-group"
                  type="text"
                  value={network[key]?.group ?? ""}
                  placeholder="224.x.x.x"
                  onChange={(e) => setEndpoint(key, "group", e.target.value)}
                />
                <span className="net-sep">:</span>
                <input
                  className="net-port"
                  type="number"
                  min="1"
                  max="65535"
                  value={network[key]?.port ?? ""}
                  onChange={(e) => setEndpoint(key, "port", e.target.value)}
                />
              </div>
            ))}
            <div className="net-row">
              <span className="net-label">HTTP port <span className="net-note">(restart required)</span></span>
              <input
                className="net-port net-port-solo"
                type="number"
                min="1"
                max="65535"
                value={network.httpPort ?? ""}
                onChange={(e) => setNetwork({ ...network, httpPort: e.target.value === "" ? "" : Number(e.target.value) })}
              />
            </div>
          </section>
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
