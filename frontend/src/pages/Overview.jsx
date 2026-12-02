/**
 * Overview.jsx
 * The fleet overview: fixed 4x4 grid of RobotCards. Heading (title + status
 * counts) is contributed to the app-wide TopBar via usePageHeader.
 */

import { Link } from "react-router-dom";
import { useTelemetry } from "../context/TelemetryProvider.jsx";
import { usePageHeader } from "../context/PageHeaderContext.jsx";
import RobotCard from "../features/robot/RobotCard.jsx";
import { DEFAULT_THRESHOLDS, DEFAULT_SCALES } from "../lib/defaults.js";

export default function Overview() {
  const { robots, config } = useTelemetry();
  const maxRobots = config?.maxRobots ?? 16;
  const thresholds = config?.thresholds ?? DEFAULT_THRESHOLDS;
  const scales = config?.scales ?? DEFAULT_SCALES;
  const names = config?.names;
  const ids = Array.from({ length: maxRobots }, (_, i) => i);

  usePageHeader({ title: "Robot Telemetry Monitor" });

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
