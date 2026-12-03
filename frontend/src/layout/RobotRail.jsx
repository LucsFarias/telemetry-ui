/**
 * RobotRail.jsx
 * Left rail: app "overview" home at the top, the recordings/replay shortcut
 * right below it, a scrollable list of every robot (SSL pattern + id, border
 * colored by status, highlighted when selected), and a settings placeholder at
 * the bottom. Clicking a robot opens /robot/:id.
 */

import { NavLink } from "react-router-dom";
import { useTelemetry } from "../context/TelemetryProvider.jsx";
import { RobotPattern } from "../features/field/RobotPattern.jsx";
import { robotStatus } from "../lib/status.js";
import { robotName } from "../lib/defaults.js";

export default function RobotRail() {
  const { robots, config, summary } = useTelemetry();
  const silentPis = summary?.silentPis ?? 0;
  const maxRobots = config?.maxRobots ?? 16;
  const names = config?.names;
  const ids = Array.from({ length: maxRobots }, (_, i) => i);

  return (
    <nav className="rail">
      <NavLink to="/" end className="rail-home" title="Game">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <rect x="2.5" y="5" width="19" height="14" rx="1.5" />
          <line x1="12" y1="5" x2="12" y2="19" />
          <circle cx="12" cy="12" r="2.5" />
          <path d="M2.5 9 h2.5 v6 h-2.5" />
          <path d="M21.5 9 h-2.5 v6 h2.5" />
        </svg>
      </NavLink>

      <NavLink to="/log" className="rail-home" title="Recordings & replay">
        ⏺
      </NavLink>

      <NavLink to="/analysis" className="rail-home" title="Analysis">
        📈
      </NavLink>

      <NavLink to="/testing" className="rail-home" title="Movement testing">
        🧪
      </NavLink>

      <NavLink
        to="/network"
        className="rail-home"
        title={silentPis ? `${silentPis} Raspberr${silentPis === 1 ? "y is" : "ies are"} on but not relaying feedback` : "Network: robots and Raspberries"}
      >
        📡
        {silentPis ? <span className="rail-badge">{silentPis}</span> : null}
      </NavLink>

      <div className="rail-list">
        {ids.map((id) => {
          const st = robotStatus(robots[id]);
          return (
            <NavLink
              key={id}
              to={`/robot/${id}`}
              title={`${robotName(names, id)}${robots[id]?.ip ? ` · ${robots[id].ip}` : ""}`}
              className={({ isActive }) => `rail-item ${st}${isActive ? " selected" : ""}`}
            >
              <RobotPattern id={id} size={30} />
              <span className="rail-id">#{id}</span>
            </NavLink>
          );
        })}
      </div>

      <NavLink
        to="/settings"
        className="rail-settings"
        title={config?.appVersion ? `Settings · v${config.appVersion}` : "Settings"}
      >
        ⚙
      </NavLink>
    </nav>
  );
}
