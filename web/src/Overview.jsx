/**
 * Overview.jsx
 * The fleet overview: fixed 4x4 grid of RobotCards. Heading (title + status
 * counts) is contributed to the app-wide TopBar via usePageHeader.
 */

import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { usePageHeader } from "./PageHeaderContext.jsx";
import RobotCard from "./RobotCard.jsx";
import { DEFAULT_THRESHOLDS, DEFAULT_SCALES } from "./defaults.js";

export default function Overview() {
  const { robots, summary, config, connected } = useTelemetry();
  const maxRobots = config?.maxRobots ?? 16;
  const thresholds = config?.thresholds ?? DEFAULT_THRESHOLDS;
  const scales = config?.scales ?? DEFAULT_SCALES;
  const names = config?.names;
  const ids = Array.from({ length: maxRobots }, (_, i) => i);

  const subtitle = useMemo(
    () => (
      <span className="stats">
        <span className={`dot ${connected ? "on" : "off"}`} />
        <span>{connected ? "live" : "disconnected"}</span>
        <span>online <b>{summary.online}</b>/{summary.robots}</span>
        <span>packets {summary.packets}</span>
        <span>errors {summary.errors}</span>
      </span>
    ),
    [connected, summary.online, summary.robots, summary.packets, summary.errors],
  );
  usePageHeader({ title: "Robot Telemetry Monitor", subtitle });

  return (
    <div className="app">
      <main className="grid">
        {ids.map((id) => (
          <Link key={id} to={`/robot/${id}`} className="card-link">
            <RobotCard
              id={id}
              data={robots[id]}
              thresholds={thresholds}
              scales={scales}
              name={names?.[id]}
            />
          </Link>
        ))}
      </main>
    </div>
  );
}
