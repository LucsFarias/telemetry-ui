/**
 * AppShell.jsx
 * App layout: fixed TopBar (+ ReplayBar when replaying) + persistent left rail
 * + routed main area.
 */

import { Outlet } from "react-router-dom";
import RobotRail from "./RobotRail.jsx";
import { TopBar } from "./TopBar.jsx";
import { ReplayBar } from "./ReplayBar.jsx";

export default function AppShell() {
  return (
    <div className="shell">
      <RobotRail />
      <div className="shell-main">
        <TopBar />
        <ReplayBar />
        <div className="shell-content">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
