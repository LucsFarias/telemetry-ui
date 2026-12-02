/**
 * AppShell.jsx
 * App layout: fixed TopBar (+ ReplayBar when replaying) + persistent left rail
 * + routed main area.
 */

import { useEffect } from "react";
import { Outlet } from "react-router-dom";
import RobotRail from "./RobotRail.jsx";
import { TopBar } from "./TopBar.jsx";
import { ReplayBar } from "../features/replay/ReplayBar.jsx";
import { useTelemetry } from "../context/TelemetryProvider.jsx";

const BASE_TITLE = "Robot Telemetry Monitor";

export default function AppShell() {
  const { replay } = useTelemetry();
  const replaying = !!replay?.active;

  // the browser tab says REPLAY too, so a background tab is never mistaken for live
  useEffect(() => {
    document.title = replaying ? `▶ REPLAY · ${BASE_TITLE}` : BASE_TITLE;
  }, [replaying]);

  // replay-mode: violet frame around the whole app on every page (styles.css)
  return (
    <div className={`shell ${replaying ? "replay-mode" : ""}`}>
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
