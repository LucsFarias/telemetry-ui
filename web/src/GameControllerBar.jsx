/**
 * GameControllerBar.jsx
 * Compact game-controller status inside the app-wide TopBar. Shows
 *   stage · command · BLUE score — YELLOW score · stage_time_left
 * Grey when the GC feed is offline.
 */

import { useTelemetry } from "./TelemetryProvider.jsx";

const COMMAND_CLASS = {
  HALT: "halt",
  STOP: "stop",
  NORMAL_START: "run",
  FORCE_START: "run",
  PREPARE_KICKOFF_YELLOW: "prep yellow",
  PREPARE_KICKOFF_BLUE: "prep blue",
  PREPARE_PENALTY_YELLOW: "prep yellow",
  PREPARE_PENALTY_BLUE: "prep blue",
  DIRECT_FREE_YELLOW: "run yellow",
  DIRECT_FREE_BLUE: "run blue",
  INDIRECT_FREE_YELLOW: "run yellow",
  INDIRECT_FREE_BLUE: "run blue",
  TIMEOUT_YELLOW: "timeout yellow",
  TIMEOUT_BLUE: "timeout blue",
  BALL_PLACEMENT_YELLOW: "placement yellow",
  BALL_PLACEMENT_BLUE: "placement blue",
};

function fmtTimeMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const sign = ms < 0 ? "-" : "";
  const abs = Math.abs(Math.round(ms / 1000));
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${sign}${m}:${String(s).padStart(2, "0")}`;
}

const shortStage = (s) => (s ? s.replace(/^NORMAL_/, "").replace(/_/g, " ").toLowerCase() : "—");
const shortCommand = (c) => (c ? c.replace(/_/g, " ") : "—");

export function GameControllerBar() {
  const { gc } = useTelemetry();
  const online = !!gc?.online;
  const command = gc?.command || "";
  const cmdCls = COMMAND_CLASS[command] || "";

  return (
    <div className={`gcbar ${online ? "on" : "off"}`}>
      <span className={`gc-dot ${online ? "on" : "off"}`} />
      <span className="gc-label">GC</span>

      <span className="gc-scores">
        <span className="gc-team blue">
          <span className="gc-team-name">{gc?.blue?.name || "Blue"}</span>
          <span className="gc-team-score">{gc?.blue?.score ?? 0}</span>
        </span>
        <span className="gc-sep">—</span>
        <span className="gc-team yellow">
          <span className="gc-team-score">{gc?.yellow?.score ?? 0}</span>
          <span className="gc-team-name">{gc?.yellow?.name || "Yellow"}</span>
        </span>
      </span>

      <span className={`gc-cmd ${cmdCls}`} title={command}>{shortCommand(command)}</span>
      <span className="gc-stage" title={gc?.stage}>{shortStage(gc?.stage)}</span>
      <span className="gc-time" title="stage time left">{fmtTimeMs(gc?.stageTimeLeftMs)}</span>
    </div>
  );
}
