/**
 * RobotRail.jsx
 * Left rail: app "overview" home at the top, a scrollable list of every robot
 * (SSL pattern + id, border colored by status, highlighted when selected), and a
 * settings placeholder at the bottom. Clicking a robot opens /robot/:id.
 */

import { NavLink } from "react-router-dom";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { RobotPattern } from "./RobotPattern.jsx";
import { robotStatus } from "./status.js";
import { robotName } from "./defaults.js";

export default function RobotRail() {
  const { robots, config } = useTelemetry();
  const maxRobots = config?.maxRobots ?? 16;
  const names = config?.names;
  const ids = Array.from({ length: maxRobots }, (_, i) => i);

  return (
    <nav className="rail">
      <NavLink to="/" end className="rail-home" title="Overview">
        ⌂
      </NavLink>

      <div className="rail-list">
        {ids.map((id) => {
          const st = robotStatus(robots[id]);
          return (
            <NavLink
              key={id}
              to={`/robot/${id}`}
              title={robotName(names, id)}
              className={({ isActive }) => `rail-item ${st}${isActive ? " selected" : ""}`}
            >
              <RobotPattern id={id} size={34} />
              <span className="rail-id">#{id}</span>
            </NavLink>
          );
        })}
      </div>

      <NavLink to="/log" className="rail-settings" title="Recordings & replay">
        ⏺
      </NavLink>
      <NavLink to="/settings" className="rail-settings" title="Settings">
        ⚙
      </NavLink>
    </nav>
  );
}
