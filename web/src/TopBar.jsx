/**
 * TopBar.jsx
 * App-wide fixed top bar that appears on every page. Left side shows the current
 * page's title + subtitle (contributed via <PageHeader/> / usePageHeader). Right
 * side hosts always-on controls: the GAME toggle (locks all robot control while
 * a match is in progress), and page-specific extras (a page can pass a `right`
 * node via usePageHeader).
 */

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
        {right ? <div className="topbar-slot">{right}</div> : null}
        <GameToggle />
      </div>
    </div>
  );
}
