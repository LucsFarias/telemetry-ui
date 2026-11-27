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
import { apiFetch } from "./api.js";

const T_FIELDS = [
  ["batteryWarn", "Battery warn (V)"],
  ["batteryCritical", "Battery critical (V)"],
  ["currentWarn", "Current warn (A)"],
  ["currentCritical", "Current critical (A)"],
  ["kickReady", "Kick ready (%)"],
  ["capacitorOver", "Capacitor over limit (%)"],
];
const S_FIELDS = [
  ["batteryFull", "Battery full (V)"],
  ["batteryEmpty", "Battery empty (V)"],
  ["currentMax", "Current max (A)"],
  ["motorSpeedMax", "Motor speed max (rad/s)"],
  ["bodySpeedMax", "Body speed max (m/s)"],
];

const NET_ROWS = [
  { key: "telemetry", label: "Robot feedback", dir: "IN", note: "robot telemetry" },
  { key: "vision", label: "SSL-Vision", dir: "IN", note: "field/ball/robots" },
  { key: "gameController", label: "Game Controller", dir: "IN", note: "referee + score" },
  { key: "control", label: "Robot command", dir: "BOTH", note: "control out + command recording in" },
  { key: "replayVision", label: "Replay Vision", dir: "OUT", note: "optional broadcast" },
  { key: "replayGameController", label: "Replay Game Controller", dir: "OUT", note: "optional broadcast" },
];

const INPUT_GROUP_KEYS = ["vision", "gameController"];
const OUTPUT_GROUP_KEYS = ["replayVision", "replayGameController"];
const ROBOT_GROUP_KEYS = ["telemetry", "control"];
const NETWORK_GROUPS = [
  {
    title: "Robot network",
    hint: "feedback in + commands in/out",
    keys: ROBOT_GROUP_KEYS,
    rows: NET_ROWS.filter((row) => ROBOT_GROUP_KEYS.includes(row.key)),
  },
  {
    title: "SSL input network",
    hint: "Vision + Game Controller in",
    keys: INPUT_GROUP_KEYS,
    rows: NET_ROWS.filter((row) => INPUT_GROUP_KEYS.includes(row.key)),
  },
  {
    title: "Replay output network",
    hint: "Vision + Game Controller out",
    keys: OUTPUT_GROUP_KEYS,
    rows: NET_ROWS.filter((row) => OUTPUT_GROUP_KEYS.includes(row.key)),
  },
];

const DEFAULT_NETWORK = {
  telemetry:      { group: "224.0.1.99", port: 19903, interfaceIp: "" },
  vision:         { group: "224.5.23.2", port: 10006, interfaceIp: "" },
  gameController: { group: "224.5.23.1", port: 10003, interfaceIp: "" },
  control:        { group: "224.0.1.99", port: 19901, interfaceIp: "" },
  replayVision:   { group: "224.5.23.2", port: 11006, interfaceIp: "" },
  replayGameController: { group: "224.5.23.1", port: 11003, interfaceIp: "" },
  httpPort: 8080,
};

const mergeNetwork = (net = {}) => ({
  ...DEFAULT_NETWORK,
  ...net,
  telemetry: { ...DEFAULT_NETWORK.telemetry, ...(net.telemetry ?? {}) },
  vision: { ...DEFAULT_NETWORK.vision, ...(net.vision ?? {}) },
  gameController: { ...DEFAULT_NETWORK.gameController, ...(net.gameController ?? {}) },
  control: { ...DEFAULT_NETWORK.control, ...(net.control ?? {}) },
  replayVision: { ...DEFAULT_NETWORK.replayVision, ...(net.replayVision ?? {}) },
  replayGameController: { ...DEFAULT_NETWORK.replayGameController, ...(net.replayGameController ?? {}) },
});

function isIPv4(s) {
  if (typeof s !== "string") return false;
  const parts = s.split(".");
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

export default function Settings() {
  const { config, reloadConfig } = useTelemetry();
  const [thresholds, setThresholds] = useState(DEFAULT_THRESHOLDS);
  const [scales, setScales] = useState(DEFAULT_SCALES);
  const [maxRobots, setMaxRobots] = useState(16);
  const [names, setNames] = useState({});
  const [network, setNetwork] = useState(DEFAULT_NETWORK);
  const [interfaces, setInterfaces] = useState([]);
  const [replayBroadcast, setReplayBroadcast] = useState(false);
  const [visionFilter, setVisionFilter] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    if (!config) return;
    const currentInterfaces = config.localInterfaces ?? [];
    const prunedNetwork = mergeNetwork(config.network);
    setThresholds({ ...DEFAULT_THRESHOLDS, ...config.thresholds });
    setScales({ ...DEFAULT_SCALES, ...config.scales });
    setMaxRobots(config.maxRobots ?? 16);
    setNames({ ...config.names });
    setNetwork(prunedNetwork);
    setInterfaces(currentInterfaces);
    setReplayBroadcast(!!config.replayBroadcast);
    setVisionFilter(!!config.visionFilter);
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

  const setInterfaceGroup = (keys, value) =>
    setNetwork((n) => {
      const next = { ...n };
      for (const key of keys) next[key] = { ...next[key], interfaceIp: value };
      return next;
    });

  const groupInterface = (keys) => {
    const values = keys.map((key) => network[key]?.interfaceIp ?? "");
    return values.every((v) => v === values[0]) ? values[0] : "__mixed__";
  };

  const endpointPayload = (ep) => ({
    group: ep.group,
    port: Number(ep.port) || 0,
    interfaceIp: isIPv4(ep.interfaceIp) ? ep.interfaceIp : "",
  });

  const refreshInterfaces = async () => {
    setStatus("refreshing interfaces…");
    await reloadConfig();
    setStatus("interfaces refreshed");
  };

  const save = async () => {
    setStatus("saving…");
    try {
      const res = await apiFetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          thresholds,
          scales,
          maxRobots: Number(maxRobots),
          names,
          replayBroadcast,
          visionFilter,
          network: {
            telemetry:      endpointPayload(network.telemetry),
            vision:         endpointPayload(network.vision),
            gameController: endpointPayload(network.gameController),
            control:        endpointPayload(network.control),
            replayVision:   endpointPayload(network.replayVision),
            replayGameController: endpointPayload(network.replayGameController),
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
  const interfaceOptions = (currentValue) => (
    <>
      <option value="">Auto interface</option>
      {currentValue === "__mixed__" ? <option value="__mixed__">Mixed interfaces</option> : null}
      {currentValue && currentValue !== "__mixed__" && !interfaces.some((iface) => iface.address === currentValue) ? (
        <option value={currentValue}>Custom ({currentValue})</option>
      ) : null}
      {interfaces.map((iface) => (
        <option key={`${iface.name}-${iface.address}`} value={iface.address}>
          {iface.label}
        </option>
      ))}
    </>
  );

  usePageHeader({
    title: "Settings",
  });

  return (
    <div className="settings">
      <div className="settings-action-row">
        <div>
          <span className="settings-action-title">Configuration</span>
          <span className="settings-action-sub">Network changes apply live after saving.</span>
        </div>
        <button className="btn primary" onClick={save}>
          Save settings
        </button>
      </div>
      <div className="settings-layout">
        <div className="settings-left">
          <section className="settings-card">
            <h2>Network</h2>
            <div className="settings-card-headline">
              <span className="settings-chip live">Live rebind</span>
              <span className="settings-chip muted">HTTP port needs restart</span>
              <button className="btn small subtle" type="button" onClick={refreshInterfaces}>Refresh interfaces</button>
            </div>
            <p className="settings-hint">
              Multicast endpoint changes apply live (backend re-binds). HTTP port
              change requires a process restart. Select Wi-Fi for robot feedback/control
              and Ethernet for SSL-Vision/Game Controller when your match network is split.
            </p>
            <div className="network-groups">
              {NETWORK_GROUPS.map((group) => {
                const selectedInterface = groupInterface(group.keys);
                const selectedLabel = selectedInterface === "__mixed__"
                  ? "Mixed"
                  : selectedInterface
                    ? (interfaces.find((iface) => iface.address === selectedInterface)?.label ?? selectedInterface)
                    : "Auto";
                return (
                  <section className="network-group-card" key={group.title}>
                    <div className="network-group-head">
                      <div>
                        <h3>{group.title}</h3>
                        <small>{group.hint}</small>
                      </div>
                      <span className={`interface-pill ${selectedInterface ? "set" : "auto"}`}>{selectedLabel}</span>
                    </div>
                    <label className="network-interface-field">
                      <span>Interface</span>
                      <select value={selectedInterface} onChange={(e) => setInterfaceGroup(group.keys, e.target.value === "__mixed__" ? "" : e.target.value)}>
                        {interfaceOptions(selectedInterface)}
                      </select>
                    </label>
                    <label className="network-interface-field manual">
                      <span>Manual IP</span>
                      <input
                        type="text"
                        value={selectedInterface === "__mixed__" ? "" : selectedInterface}
                        placeholder="optional local interface IP"
                        onChange={(e) => setInterfaceGroup(group.keys, e.target.value.trim())}
                      />
                    </label>
                    <div className="network-endpoints">
                      {group.rows.map(({ key, label, dir, note }) => (
                        <div className="endpoint-card" key={key}>
                          <div className="endpoint-head">
                            <span className="net-label">
                              <b className={`net-dir ${dir.toLowerCase()}`}>{dir}</b>
                              <span>
                                {label}
                                <small>{note}</small>
                              </span>
                            </span>
                          </div>
                          <label className="endpoint-input">
                            <span>Multicast group</span>
                            <input
                              type="text"
                              value={network[key]?.group ?? ""}
                              placeholder="224.x.x.x"
                              onChange={(e) => setEndpoint(key, "group", e.target.value)}
                            />
                          </label>
                          <label className="endpoint-input port">
                            <span>Port</span>
                            <input
                              type="number"
                              min="1"
                              max="65535"
                              value={network[key]?.port ?? ""}
                              onChange={(e) => setEndpoint(key, "port", e.target.value)}
                            />
                          </label>
                        </div>
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
            <label className={`field replay-toggle ${replayBroadcast ? "on" : "off"}`}>
              <span>
                Broadcast replay to network
                <small>Re-sends replayed SSL-Vision and Game Controller packets to the replay output ports for external tools.</small>
              </span>
              <b className={`settings-chip ${replayBroadcast ? "live" : "muted"}`}>{replayBroadcast ? "ON" : "OFF"}</b>
              <input
                type="checkbox"
                checked={replayBroadcast}
                onChange={(e) => setReplayBroadcast(e.target.checked)}
              />
            </label>
            <label className={`field replay-toggle ${visionFilter ? "on" : "off"}`}>
              <span>
                Vision filter (Kalman)
                <small>Fuses the cameras, rejects outlier detections and estimates velocity with a Kalman filter. Applies to the field view, replay and test analysis.</small>
              </span>
              <b className={`settings-chip ${visionFilter ? "live" : "muted"}`}>{visionFilter ? "ON" : "OFF"}</b>
              <input
                type="checkbox"
                checked={visionFilter}
                onChange={(e) => setVisionFilter(e.target.checked)}
              />
            </label>
            <div className="endpoint-card http-endpoint-card">
              <div className="endpoint-head">
                <span className="net-label">
                  <b className="net-dir out">HTTP</b>
                  <span>
                    HTTP server
                    <small>restart required</small>
                  </span>
                </span>
              </div>
              <label className="endpoint-input port">
                <span>Port</span>
                <input
                  type="number"
                  min="1"
                  max="65535"
                  value={network.httpPort ?? ""}
                  onChange={(e) => setNetwork({ ...network, httpPort: e.target.value === "" ? "" : Number(e.target.value) })}
                />
              </label>
            </div>
          </section>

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
