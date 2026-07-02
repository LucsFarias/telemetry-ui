/**
 * Game.jsx
 * Match view: the live Game-Controller state (scoreboard, stage, command,
 * per-team cards / timeouts / goalkeeper) next to a large top-down FieldView.
 * Both feeds come from the shared SSE stream via useTelemetry.
 */

import { useMemo } from "react";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { usePageHeader } from "./PageHeaderContext.jsx";
import { FieldView } from "./FieldView.jsx";
import { RobotPattern } from "./RobotPattern.jsx";
import { robotStatus } from "./status.js";
import { batteryColor, capacityColor } from "./colors.js";
import { DEFAULT_THRESHOLDS } from "./defaults.js";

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

function RobotMini({ id, robot, name, thresholds }) {
  const st = robotStatus(robot);
  const critical = robot?.alerts?.some((a) => a.level === "critical");
  const alerts = robot?.alerts?.length ?? 0;
  return (
    <div className={`game-robot-mini ${st}`}>
      <div className="game-robot-id">
        <RobotPattern id={id} size={20} />
        <span>#{id}</span>
      </div>
      <div className="game-robot-name" title={name || `Robot ${id}`}>{name || `Robot ${id}`}</div>
      <div className="game-robot-metrics">
        <div className="game-robot-stat" title="Battery" style={{ color: robot ? batteryColor(robot.battery, thresholds) : undefined }}>
          {robot && robot.battery <= thresholds.batteryWarn ? "🪫" : "🔋"} {robot ? `${robot.battery.toFixed(1)}V` : "—"}
        </div>
        <div className={`game-robot-ir ${robot?.irBall ? "on" : "off"}`} title={robot?.irBall ? "IR sees ball" : "IR no ball"}>
          💡 {robot?.irBall ? "on" : "off"}
        </div>
        <div className="game-robot-stat" title="Capacitor charge" style={{ color: robot ? capacityColor(robot.kickLoad, thresholds) : undefined }}>
          ⚡ {robot ? `${robot.kickLoad.toFixed(0)}%` : "—"}
        </div>
        <div className={`game-robot-alert ${critical ? "critical" : alerts ? "warn" : ""}`} title="Alerts">
          {alerts ? `⚠ ${alerts}` : "✓"}
        </div>
      </div>
    </div>
  );
}

function TeamStats({ side, team }) {
  return (
    <div className={`gc-pop-team ${side}`}>
      <div className="gc-pop-team-head">
        <span className="gc-pop-swatch" />
        <span className="gc-pop-team-name">{team?.name || side.toUpperCase()}</span>
        <span className="gc-pop-team-score">{team?.score ?? 0}</span>
      </div>
      <dl className="gc-pop-stats">
        <div><dt>Yellow cards</dt><dd>{team?.yellowCards ?? 0}</dd></div>
        <div><dt>Red cards</dt><dd>{team?.redCards ?? 0}</dd></div>
        <div><dt>Timeouts</dt><dd>{team?.timeouts ?? 0}</dd></div>
        <div><dt>Timeout time</dt><dd>{fmtTimeMs(team?.timeoutTimeMs)}</dd></div>
        <div><dt>Goalkeeper</dt><dd>#{team?.goalkeeper ?? 0}</dd></div>
      </dl>
    </div>
  );
}

export default function Game() {
  const { gc, field, config, robots } = useTelemetry();
  const online = !!gc?.online;
  const ourTeam = config?.team ?? "blue";
  const thresholds = config?.thresholds ?? DEFAULT_THRESHOLDS;
  const scales = config?.scales;
  const maxRobots = Math.max(1, Math.min(64, Number(config?.maxRobots) || 16));
  const robotIds = Array.from({ length: maxRobots }, (_, i) => i);

  const subtitle = useMemo(
    () => (
      <span className="stats">
        <span className={`dot ${online ? "on" : "off"}`} />
        <span>{online ? "GC live" : "GC offline"}</span>
      </span>
    ),
    [online],
  );
  usePageHeader({ title: "Game", subtitle });

  const cmdCls = COMMAND_CLASS[gc?.command] || "";
  const nextCls = COMMAND_CLASS[gc?.nextCommand] || "";

  return (
    <div className="game-page">
      <div className="game-field field-panel">
        <div className="game-field-top">
          <div className="game-scoreboard">
            <div className="game-team blue">
              <span className="game-team-swatch" />
              <span className="game-team-name" title={gc?.blue?.name || "Blue"}>{gc?.blue?.name || "Blue"}</span>
              <span className="game-team-score">{gc?.blue?.score ?? 0}</span>
            </div>
            <span className="game-team-sep">vs</span>
            <div className="game-team yellow">
              <span className="game-team-swatch" />
              <span className="game-team-name" title={gc?.yellow?.name || "Yellow"}>{gc?.yellow?.name || "Yellow"}</span>
              <span className="game-team-score">{gc?.yellow?.score ?? 0}</span>
            </div>
          </div>

          <div className="game-gc-status">
            <div className="game-gc-cell">
              <span className="game-gc-label">Command</span>
              <span className={`gc-cmd ${cmdCls}`} title={gc?.command}>{shortCommand(gc?.command)}</span>
            </div>
            <div className="game-gc-cell">
              <span className="game-gc-label">Stage</span>
              <span className="game-gc-value">{shortStage(gc?.stage)}</span>
            </div>
            <div className="game-gc-cell">
              <span className="game-gc-label">Time left</span>
              <span className="game-gc-value">{fmtTimeMs(gc?.stageTimeLeftMs)}</span>
            </div>
            {gc?.nextCommand ? (
              <div className="game-gc-cell">
                <span className="game-gc-label">Next</span>
                <span className={`gc-cmd ${nextCls}`}>{shortCommand(gc.nextCommand)}</span>
              </div>
            ) : null}
          </div>

          {!online ? <div className="game-gc-offline">waiting for Game-Controller…</div> : null}
        </div>

        <div className="field-head">
          <span className="field-title">Field</span>
          <span className="field-meta">
            <span className={`online-pill ${field?.online ? "on" : "off"}`}>
              <span className={`dot ${field?.online ? "on" : "off"}`} />
              {field?.online ? "SSL-VISION LIVE" : "NO VISION"}
            </span>
            <span className="field-legend">
              <span className="swatch blue" /> blue
              <span className="swatch yellow" /> yellow
              <span className="swatch ball" /> ball
            </span>
          </span>
        </div>
        <FieldView
          field={field}
          team={ourTeam}
          ourTeam={ourTeam}
          robotData={robots}
          names={config?.names}
          thresholds={thresholds}
          scales={scales}
        />
      </div>

      <section className="game-robots-card">
        <div className="game-robots-head">
          <span>Robots</span>
          <span className="game-robots-sub">🔋 battery · 💡 IR · ⚡ capacitor · ⚠ alerts</span>
        </div>
        <div className="game-robots-list">
          {robotIds.map((id) => (
            <RobotMini
              key={id}
              id={id}
              robot={robots[id]}
              name={config?.names?.[id]}
              thresholds={thresholds}
            />
          ))}
        </div>
      </section>

      <aside className="game-gc">
        <div className="game-gc-detail-head">
          <span>Game Controller details</span>
          <span className={`online-pill ${online ? "on" : "off"}`}>
            <span className={`dot ${online ? "on" : "off"}`} />
            {online ? "LIVE" : "OFFLINE"}
          </span>
        </div>
        <div className="gc-pop-teams">
          <TeamStats side="blue" team={gc?.blue} />
          <TeamStats side="yellow" team={gc?.yellow} />
        </div>
      </aside>
    </div>
  );
}
