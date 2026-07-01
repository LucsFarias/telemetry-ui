/**
 * AppShell.jsx
 * App layout: fixed TopBar + persistent left rail + routed main area.
 */

import { Outlet } from "react-router-dom";
import RobotRail from "./RobotRail.jsx";
import { TopBar } from "./TopBar.jsx";

export default function AppShell() {
  return (
    <div className="shell">
      <RobotRail />
      <div className="shell-main">
        <TopBar />
        <div className="shell-content">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
