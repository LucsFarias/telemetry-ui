/**
 * TopBar.jsx
 * App-wide fixed top bar that appears on every page. Left side shows the current
 * page's title + subtitle (contributed via <PageHeader/> / usePageHeader). Right
 * side hosts always-on controls: the GAME toggle (locks all robot control while
 * a match is in progress), and page-specific extras (a page can pass a `right`
 * node via usePageHeader). Center hosts the SSL Game-Controller readout, and
 * a small RECORDING pill appears whenever a recording is active.
 */

import { Link } from "react-router-dom";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { useHeaderState } from "./PageHeaderContext.jsx";
import { GameControllerBar } from "./GameControllerBar.jsx";

function GameToggle() {
  const { gameOn, setGameOn } = useTelemetry();
  return (
    <button
      type="button"
      className={`game-toggle ${gameOn ? "on" : "off"}`}
      onClick={() => setGameOn(!gameOn)}
      title={gameOn
        ? "Game is ON — robot controls are locked. Click to allow control."
        : "Game is OFF — robot controls active. Click to lock during match."}
    >
      <span className="dot" />
      GAME {gameOn ? "ON" : "OFF"}
    </button>
  );
}

function RecordingPill() {
  const { recording } = useTelemetry();
  if (!recording?.active) return null;
  const s = Math.floor((recording.durationMs || 0) / 1000);
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return (
    <Link to="/log" className="rec-pill" title="Recording — click for details">
      <span className="rec-dot" />
      REC {mm}:{ss}
    </Link>
  );
}

export function TopBar() {
  const { title, subtitle, right } = useHeaderState();

  return (
    <div className="topbar">
      <div className="topbar-left">
        <div className="topbar-title">{title || "\u00A0"}</div>
        {subtitle ? <div className="topbar-subtitle">{subtitle}</div> : null}
      </div>
      <div className="topbar-center">
        <GameControllerBar />
      </div>
      <div className="topbar-right">
        <RecordingPill />
        {right ? <div className="topbar-slot">{right}</div> : null}
        <GameToggle />
      </div>
    </div>
  );
}
