/**
 * App.jsx
 * Top bar (live status + counters) and a fixed grid of up to maxRobots slots.
 * Always renders every slot so missing robots show as placeholders.
 */

import { useTelemetry } from "./useTelemetry.js";
import RobotCard from "./RobotCard.jsx";

// used until /api/config arrives, so colors are sane on first paint
const DEFAULT_THRESHOLDS = {
  batteryWarn: 16.0,
  batteryCritical: 15.5,
  capacityWarn: 40,
  capacityCritical: 70,
  currentWarn: 20,
  currentCritical: 32,
};
const DEFAULT_SCALES = {
  batteryFull: 16.8,
  batteryEmpty: 14.0,
  currentMax: 40,
  motorSpeedMax: 200,
  bodySpeedMax: 5,
};

export default function App() {
  const { robots, summary, config, connected } = useTelemetry();
  const maxRobots = config?.maxRobots ?? 16;
  const thresholds = config?.thresholds ?? DEFAULT_THRESHOLDS;
  const scales = config?.scales ?? DEFAULT_SCALES;
  const ids = Array.from({ length: maxRobots }, (_, i) => i);

  return (
    <div className="app">
      <header className="topbar">
        <h1>Robot Telemetry Monitor</h1>
        <div className="stats">
          <span className={`dot ${connected ? "on" : "off"}`} />
          <span>{connected ? "live" : "disconnected"}</span>
          <span>
            online <b>{summary.online}</b>/{summary.robots}
          </span>
          <span>packets {summary.packets}</span>
          <span>errors {summary.errors}</span>
        </div>
      </header>

      <main className="grid">
        {ids.map((id) => (
          <RobotCard key={id} id={id} data={robots[id]} thresholds={thresholds} scales={scales} />
        ))}
      </main>
    </div>
  );
}
