/**
 * AppShell.jsx
 * App layout: persistent left rail + routed main area (Overview or RobotDetail).
 */

import { Outlet } from "react-router-dom";
import RobotRail from "./RobotRail.jsx";

export default function AppShell() {
  return (
    <div className="shell">
      <RobotRail />
      <div className="shell-main">
        <Outlet />
      </div>
    </div>
  );
}
