/**
 * Game.jsx
 * Match view: the live Game-Controller state (scoreboard, stage, command,
 * per-team cards / timeouts / goalkeeper) next to a large top-down FieldView.
 * Both feeds come from the shared SSE stream via useTelemetry.
 */

import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { usePageHeader } from "./PageHeaderContext.jsx";
import { FieldView } from "./FieldView.jsx";
import { RobotPattern } from "./RobotPattern.jsx";
import { robotStatus } from "./status.js";
import { batteryColor, capacityColor, currentColor } from "./colors.js";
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
const countRisk = (robot) => robot?.stallRisk?.filter((v) => !!v).length ?? 0;

function RobotMini({ id, robot, name, thresholds, visionOnline }) {
  const st = robotStatus(robot);
  const critical = robot?.alerts?.some((a) => a.level === "critical");
  const alerts = robot?.alerts?.length ?? 0;
  const label = name || `Robot ${id}`;
  const currentPeak = robot?.current?.length ? Math.max(...robot.current.map((v) => Math.abs(v))) : null;
  const riskCount = countRisk(robot);
  return (
    <Link className={`game-robot-mini ${st}`} to={`/robot/${id}`}>
      <div className="game-robot-id">
        <RobotPattern id={id} size={18} />
        <span>#{id}</span>
      </div>
      <div className={`game-robot-vision ${visionOnline ? "on" : "off"}`} title={visionOnline ? "Seen by SSL-Vision" : "Not seen by SSL-Vision"}>👁</div>
      <div className="game-robot-metrics">
        <div className="game-robot-stat battery" title="Battery" style={{ color: robot ? batteryColor(robot.battery, thresholds) : undefined }}>
          {robot && robot.battery <= thresholds.batteryWarn ? "🪫" : "🔋"} {robot ? `${robot.battery.toFixed(2)}V` : "—"}
        </div>
        <div className="game-robot-stat current" title="Peak motor current" style={{ color: currentPeak != null ? currentColor(currentPeak, thresholds) : undefined }}>
          🔌 {currentPeak != null ? `${currentPeak.toFixed(1)}A` : "—"}
        </div>
        <div className={`game-robot-risk ${riskCount ? "on" : ""}`} title="Firmware stall-risk motors">
          🛑 {riskCount || "—"}
        </div>
        <div className={`game-robot-ir ${robot?.irBall ? "on" : "off"}`} title={robot?.irBall ? "IR sees ball" : "IR no ball"}>
          💡
        </div>
        <div className="game-robot-stat capacitor" title="Capacitor charge" style={{ color: robot ? capacityColor(robot.kickLoad, thresholds) : undefined }}>
          ⚡ {robot ? `${robot.kickLoad.toFixed(0)}%` : "—"}
        </div>
        <div className={`game-robot-alert ${critical ? "critical" : alerts ? "warn" : ""}`} title="Alerts">
          {alerts ? `⚠️ ${alerts}` : "✓"}
        </div>
      </div>
      <div className="game-robot-hover">
        <div className="game-robot-hover-title">#{id} · {label}</div>
        <div><span>Status</span><b>{robot ? (robot.online ? "online" : "offline") : "no telemetry"}</b></div>
        <div><span>Vision</span><b>{visionOnline ? "seen" : "missing"}</b></div>
        <div><span>Battery</span><b>{robot ? `${robot.battery.toFixed(2)} V` : "—"}</b></div>
        <div><span>Current</span><b>{robot ? robot.current.map((v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}`).join(" / ") + " A" : "—"}</b></div>
        <div><span>Stall risk</span><b>{robot ? (riskCount ? `${riskCount} motor(s)` : "none") : "—"}</b></div>
        <div><span>IR ball</span><b>{robot?.irBall ? "yes" : "no"}</b></div>
        <div><span>Capacitor</span><b>{robot ? `${robot.kickLoad.toFixed(0)}%` : "—"}</b></div>
        {alerts ? <div><span>Alerts</span><b>{alerts}</b></div> : null}
        <div className="game-robot-hover-foot">click to open robot page</div>
      </div>
    </Link>
  );
}

function CompactTeamStats({ side, team }) {
  return (
    <div className={`game-gc-compact-team ${side}`}>
      <span className="game-gc-compact-side">{side === "blue" ? "Blue" : "Yellow"}</span>
      <span title="Yellow cards">🟨 {team?.yellowCards ?? 0}</span>
      <span title="Red cards">🟥 {team?.redCards ?? 0}</span>
      <span title="Timeouts">⏱ {team?.timeouts ?? 0}</span>
      <span title="Timeout time">⌛ {fmtTimeMs(team?.timeoutTimeMs)}</span>
      <span title="Goalkeeper">🧤 #{team?.goalkeeper ?? 0}</span>
    </div>
  );
}

export default function Game() {
  const navigate = useNavigate();
  const { gc, field, config, robots } = useTelemetry();
  const online = !!gc?.online;
  const ourTeam = config?.team ?? "blue";
  const thresholds = config?.thresholds ?? DEFAULT_THRESHOLDS;
  const scales = config?.scales;
  const maxRobots = Math.max(1, Math.min(64, Number(config?.maxRobots) || 16));
  const robotIds = Array.from({ length: maxRobots }, (_, i) => i);
  const visionIds = useMemo(() => {
    const seen = new Set();
    for (const r of field?.robots ?? []) {
      if (r.team === ourTeam) seen.add(r.id);
    }
    return seen;
  }, [field, ourTeam]);

  usePageHeader({ title: "Game" });

  const cmdCls = COMMAND_CLASS[gc?.command] || "";
  const nextCls = COMMAND_CLASS[gc?.nextCommand] || "";

  return (
    <div className="game-page">
      <div className="game-field field-panel">
        <div className="game-field-top">
          <div className="game-scoreboard">
            <div className={`game-team blue ${!online ? "offline" : ""}`}>
              <span className="game-team-swatch" />
              <span className="game-team-name" title={gc?.blue?.name || "Blue"}>{gc?.blue?.name || "Blue"}</span>
              <span className="game-team-score">{gc?.blue?.score ?? 0}</span>
            </div>
            <span className="game-team-sep">
              {!online ? <span className="offline-status compact"><span className="dot off" />NO GC</span> : null}
              <span>-</span>
            </span>
            <div className={`game-team yellow ${!online ? "offline" : ""}`}>
              <span className="game-team-score">{gc?.yellow?.score ?? 0}</span>
              <span className="game-team-swatch" />
              <span className="game-team-name" title={gc?.yellow?.name || "Yellow"}>{gc?.yellow?.name || "Yellow"}</span>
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

          <div className="game-gc-compact">
            <div className="game-gc-compact-head">
              <span>GC details</span>
            </div>
            <CompactTeamStats side="blue" team={gc?.blue} />
            <CompactTeamStats side="yellow" team={gc?.yellow} />
          </div>
        </div>

        <div className="field-head">
          <span className="field-title">Field</span>
          <span className="field-meta">
            <span className={`online-pill ${field?.online ? "on" : "off"}`}>
              <span className={`dot ${field?.online ? "on" : "off"}`} />
              {field?.online ? "VISION LIVE" : "NO VISION"}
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
          onRobotClick={(id) => navigate(`/robot/${id}`)}
        />
      </div>

      <section className="game-robots-card">
        <div className="game-robots-head">
          <span>Robots</span>
          <span className="game-robots-sub">🔋 bat · 🔌 cur · 🛑 risk · 💡 IR · ⚡ cap · ⚠️</span>
        </div>
        <div className="game-robots-list">
          {robotIds.map((id) => (
            <RobotMini
              key={id}
              id={id}
              robot={robots[id]}
              name={config?.names?.[id]}
              thresholds={thresholds}
              visionOnline={visionIds.has(id)}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
