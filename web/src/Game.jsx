/**
 * Game.jsx
 * Match view: the live field next to robot, Game-Controller detail, and event
 * panels.
 * Both feeds come from the shared SSE stream via useTelemetry.
 */

import { memo, useCallback, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { usePageHeader } from "./PageHeaderContext.jsx";
import { FieldView } from "./FieldView.jsx";
import { GcEventsList } from "./GameControllerBar.jsx";
import { RobotPattern } from "./RobotPattern.jsx";
import { robotStatus } from "./status.js";
import { batteryColor, capacityColor, currentColor } from "./colors.js";
import { DEFAULT_THRESHOLDS } from "./defaults.js";

function fmtTimeMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const sign = ms < 0 ? "-" : "";
  const abs = Math.abs(Math.round(ms / 1000));
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${sign}${m}:${String(s).padStart(2, "0")}`;
}

const activeYellows = (team) => team?.yellowCardTimesMs ?? [];
const activeYellowText = (team) => {
  const cards = activeYellows(team);
  if (!cards.length) return "0";
  return fmtTimeMs(Math.min(...cards));
};

function RobotMini({ id, robot, name, thresholds, visionOnline }) {
  // the hover card is only mounted while hovered (CSS still controls its look)
  const [hovered, setHovered] = useState(false);
  const st = robotStatus(robot);
  const critical = robot?.alerts?.some((a) => a.level === "critical");
  const alerts = robot?.alerts?.length ?? 0;
  const label = name || `Robot ${id}`;
  const currentPeak = robot?.current?.length ? Math.max(...robot.current.map((v) => Math.abs(v))) : null;
  // dribbler asked for by the command in effect (unification, this UI or replay)
  const dribbler = !!robot?.command?.dribbler;
  const locked = !!robot?.command?.robotLockedToMove;
  return (
    <Link
      className={`game-robot-mini ${st}`}
      to={`/robot/${id}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div className="game-robot-id">
        <RobotPattern id={id} size={18} />
        <span>#{id}</span>
      </div>
      <div className={`game-robot-vision ${visionOnline ? "on" : "off"}`} title={visionOnline ? "Seen by SSL-Vision" : "Not seen by SSL-Vision"}>👁</div>
      <div className="game-robot-metrics">
        <div className={`game-robot-drib locked ${locked ? "on" : "off"}`} title={locked ? "Locked to move" : "Not locked to move"}>
          <span className="game-robot-drib-dot" />
        </div>
        <div className={`game-robot-drib ${dribbler ? "on" : "off"}`} title={dribbler ? "Dribbler on" : "Dribbler off"}>
          <span className="game-robot-drib-dot" />
        </div>
        <div className="game-robot-stat battery" title="Battery" style={{ color: robot ? batteryColor(robot.battery, thresholds) : undefined }}>
          {robot && robot.battery <= thresholds.batteryWarn ? "🪫" : "🔋"} {robot ? `${robot.battery.toFixed(2)}V` : "—"}
        </div>
        <div className="game-robot-stat current" title="Peak motor current" style={{ color: currentPeak != null ? currentColor(currentPeak, thresholds) : undefined }}>
          🔌 {currentPeak != null ? `${currentPeak.toFixed(1)}A` : "—"}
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
      {hovered ? (
        <div className="game-robot-hover">
          <div className="game-robot-hover-title">#{id} · {label}</div>
          <div><span>Status</span><b>{robot ? (robot.online ? "online" : "offline") : "no telemetry"}</b></div>
          <div><span>Vision</span><b>{visionOnline ? "seen" : "missing"}</b></div>
          <div><span>Locked to move</span><b>{locked ? "yes" : "no"}</b></div>
          <div><span>Dribbler</span><b>{dribbler ? "on" : "off"}</b></div>
          <div><span>Battery</span><b>{robot ? `${robot.battery.toFixed(2)} V` : "—"}</b></div>
          <div><span>Current</span><b>{robot ? robot.current.map((v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}`).join(" / ") + " A" : "—"}</b></div>
          <div><span>IR ball</span><b>{robot?.irBall ? "yes" : "no"}</b></div>
          <div><span>Capacitor</span><b>{robot ? `${robot.kickLoad.toFixed(0)}%` : "—"}</b></div>
          {alerts ? <div><span>Alerts</span><b>{alerts}</b></div> : null}
          <div className="game-robot-hover-foot">click to open robot page</div>
        </div>
      ) : null}
    </Link>
  );
}

/**
 * What a RobotMini shows, as text: the SSE hands over brand-new robot objects
 * 10x per second, so a shallow memo would never skip. Comparing the rendered
 * values lets the 16 rows skip re-rendering when nothing visible changed.
 */
function robotMiniKey(r) {
  if (!r) return "";
  const alerts = r.alerts ?? [];
  return [
    r.online ? 1 : 0,
    alerts.length,
    alerts.some((a) => a.level === "critical") ? 1 : 0,
    r.battery?.toFixed(2),
    r.kickLoad?.toFixed(0),
    r.irBall ? 1 : 0,
    (r.current ?? []).map((v) => v.toFixed(1)).join(","),
    r.command?.dribbler ? 1 : 0,
    r.command?.robotLockedToMove ? 1 : 0,
  ].join("|");
}

const MemoRobotMini = memo(RobotMini, (a, b) =>
  a.id === b.id &&
  a.name === b.name &&
  a.thresholds === b.thresholds &&
  a.visionOnline === b.visionOnline &&
  robotMiniKey(a.robot) === robotMiniKey(b.robot),
);

function GcDetailPanel({ gc, field, sourceLabel = "LIVE" }) {
  const online = !!gc?.online;
  const visibleByTeam = useMemo(() => {
    const counts = { blue: 0, yellow: 0 };
    for (const r of field?.robots ?? []) {
      if (r.team === "blue" || r.team === "yellow") counts[r.team]++;
    }
    return counts;
  }, [field]);
  return (
    <section className="game-gc-card">
      <div className="game-events-head">
        <span>GC details</span>
        <span className={`online-pill ${online ? "on" : "off"}`}>
          <span className={`dot ${online ? "on" : "off"}`} />
          {online ? `GC ${sourceLabel}` : "NO GC"}
        </span>
      </div>
      <div className="game-gc-table" role="table" aria-label="Game controller team comparison">
        <div className="game-gc-table-head" role="row">
          <span>Team</span>
          <span>🟨 time</span>
          <span>Σ🟨</span>
          <span>🟥</span>
          <span>Fouls</span>
          <span>🤖 in/max</span>
          <span>⏱ timeout</span>
          <span>🧤 GK</span>
        </div>
        <CompactTeamStats side="blue" team={gc?.blue} visibleRobots={visibleByTeam.blue} />
        <CompactTeamStats side="yellow" team={gc?.yellow} visibleRobots={visibleByTeam.yellow} />
      </div>
      {gc?.currentActionTimeRemainingMs != null ? (
        <div className="game-gc-action-time">
          <span>Current action</span>
          <b>{fmtTimeMs(gc.currentActionTimeRemainingMs)}</b>
        </div>
      ) : null}
    </section>
  );
}

function CompactTeamStats({ side, team, visibleRobots }) {
  const maxAllowed = team?.maxAllowedBots ?? "—";
  const timeout = `${team?.timeouts ?? 0} · ${fmtTimeMs(team?.timeoutTimeMs)}`;
  return (
    <div className={`game-gc-team-row ${side}`} role="row">
      <span className="game-gc-team-name" title={team?.name || side}>{side === "blue" ? "Blue" : "Yellow"}</span>
      <span title="Shortest active yellow-card timer">{activeYellowText(team)}</span>
      <span title="Total yellow cards">{team?.yellowCards ?? 0}</span>
      <span title="Red cards">{team?.redCards ?? 0}</span>
      <span title="Countable fouls">{team?.foulCounter ?? 0}</span>
      <span title="Robots visible / max allowed">{visibleRobots}/{maxAllowed}</span>
      <span title="Timeouts left · timeout time">{timeout}</span>
      <span title="Goalkeeper">#{team?.goalkeeper ?? 0}</span>
    </div>
  );
}

export default function Game() {
  const navigate = useNavigate();
  const { gc, field, config, robots, replay } = useTelemetry();
  const sourceLabel = replay?.active ? "REPLAY" : "LIVE";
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

  const openRobot = useCallback((id) => navigate(`/robot/${id}`), [navigate]);

  usePageHeader({ title: "Game" });

  return (
    <div className="game-page">
      <div className="game-field field-panel">
        <div className="field-head">
          <span className="field-title">Field</span>
          <span className="field-meta">
            <span className={`online-pill ${field?.online ? "on" : "off"}`}>
              <span className={`dot ${field?.online ? "on" : "off"}`} />
              {field?.online ? `VISION ${sourceLabel}` : "NO VISION"}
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
          onRobotClick={openRobot}
        />
      </div>

      <section className="game-robots-card">
        <div className="game-robots-head">
          <span>Robots</span>
          <span className="game-robots-sub">● locked · ● dribbler · 🔋 bat · 🔌 cur · 🛑 risk · 💡 IR · ⚡ cap · ⚠️</span>
        </div>
        <div className="game-robots-list">
          {robotIds.map((id) => (
            <MemoRobotMini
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

      <GcDetailPanel gc={gc} field={field} sourceLabel={sourceLabel} />

      <section className="game-events-card">
        <div className="game-events-head">
          <span>Latest GC events</span>
          {gc?.currentActionTimeRemainingMs != null ? (
            <small>action {fmtTimeMs(gc.currentActionTimeRemainingMs)}</small>
          ) : null}
        </div>
        <GcEventsList events={gc?.gameEvents} />
      </section>
    </div>
  );
}
