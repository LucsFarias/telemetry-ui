/**
 * GameControllerBar.jsx
 * Compact game-controller status inside the app-wide TopBar. Shows
 *   stage · command · BLUE score — YELLOW score · stage_time_left
 * Grey when the GC feed is offline. Hover/focus opens a popover with the
 * secondary GC fields (next command, per-team cards / timeouts / goalkeeper).
 */

import { useEffect, useRef, useState } from "react";
import { useTelemetry } from "../context/TelemetryProvider.jsx";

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
const activeYellows = (team) => team?.yellowCardTimesMs ?? [];
const activeYellowText = (team) => {
  const cards = activeYellows(team);
  if (!cards.length) return "0";
  return `${cards.length} · ${fmtTimeMs(Math.min(...cards))}`;
};

function eventTime(e) {
  if (!e?.createdAtMs) return "";
  return new Date(e.createdAtMs).toLocaleTimeString();
}

export function GcEventsList({ events, compact = false }) {
  const latest = (events ?? []).slice(-5).reverse();
  if (!latest.length) return <div className="gc-pop-events-empty">no active GC events</div>;
  return (
    <div className={`gc-pop-events ${compact ? "compact" : ""}`}>
      {latest.map((e, i) => (
        <div className="gc-pop-event" key={`${e.id || e.type}-${i}`}>
          <span className={`gc-pop-event-team ${e.team || ""}`}>{e.team || "GC"}</span>
          <span className="gc-pop-event-main">
            <b>{e.label}</b>
            {e.message ? <small>{e.message}</small> : null}
          </span>
          {e.createdAtMs ? <time>{eventTime(e)}</time> : null}
        </div>
      ))}
    </div>
  );
}

/** Popover: one row of details per team plus 'next command'. */
function GcPopover({ gc }) {
  const Team = ({ side, team }) => (
    <div className={`gc-pop-team ${side}`}>
      <div className="gc-pop-team-head">
        <span className="gc-pop-swatch" />
        <span className="gc-pop-team-name">{team?.name || side.toUpperCase()}</span>
        <span className="gc-pop-team-score">{team?.score ?? 0}</span>
      </div>
      <dl className="gc-pop-stats">
        <div><dt>🟨 time</dt><dd>{activeYellowText(team)}</dd></div>
        <div><dt>Σ🟨 yellows</dt><dd>{team?.yellowCards ?? 0}</dd></div>
        <div><dt>🟥 reds</dt><dd>{team?.redCards ?? 0}</dd></div>
        <div><dt>Fouls</dt><dd>{team?.foulCounter ?? 0}</dd></div>
        <div><dt>⏱ timeouts</dt><dd>{team?.timeouts ?? 0}</dd></div>
        <div><dt>⌛ timeout</dt><dd>{fmtTimeMs(team?.timeoutTimeMs)}</dd></div>
        <div><dt>🤖 max bots</dt><dd>{team?.maxAllowedBots ?? "—"}</dd></div>
        <div><dt>📍 placement</dt><dd>{team?.ballPlacementFailures ?? 0}</dd></div>
        <div><dt>🧤 goalkeeper</dt><dd>#{team?.goalkeeper ?? 0}</dd></div>
      </dl>
    </div>
  );

  return (
    <div className="gc-popover" role="dialog" aria-label="Game controller details">
      <div className="gc-pop-row">
        <span className="gc-pop-label">Command</span>
        <span className={`gc-cmd ${COMMAND_CLASS[gc?.command] || ""}`}>{shortCommand(gc?.command)}</span>
      </div>
      {gc?.nextCommand ? (
        <div className="gc-pop-row">
          <span className="gc-pop-label">Next</span>
          <span className={`gc-cmd ${COMMAND_CLASS[gc.nextCommand] || ""}`}>{shortCommand(gc.nextCommand)}</span>
        </div>
      ) : null}
      <div className="gc-pop-row">
        <span className="gc-pop-label">Stage</span>
        <span className="gc-pop-value">{shortStage(gc?.stage)}</span>
        <span className="gc-pop-label right">Time left</span>
        <span className="gc-pop-value">{fmtTimeMs(gc?.stageTimeLeftMs)}</span>
      </div>
      {gc?.currentActionTimeRemainingMs != null ? (
        <div className="gc-pop-row">
          <span className="gc-pop-label">Action</span>
          <span className="gc-pop-value">{fmtTimeMs(gc.currentActionTimeRemainingMs)}</span>
        </div>
      ) : null}
      <div className="gc-pop-teams">
        <Team side="blue" team={gc?.blue} />
        <Team side="yellow" team={gc?.yellow} />
      </div>
      <div className="gc-pop-events-wrap">
        <div className="gc-pop-section-title">Latest GC events</div>
        <GcEventsList events={gc?.gameEvents} compact />
      </div>
    </div>
  );
}

export function GameControllerBar() {
  const { gc } = useTelemetry();
  const [open, setOpen] = useState(false);
  const closeTimer = useRef(null);
  const online = !!gc?.online;
  const command = gc?.command || "";
  const cmdCls = COMMAND_CLASS[command] || "";

  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const keepOpen = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const closeSoon = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 150);
  };

  return (
    <div
      className={`gcbar-wrap ${open ? "open" : ""}`}
      onMouseEnter={keepOpen}
      onMouseLeave={closeSoon}
      onFocus={keepOpen}
      onBlur={closeSoon}
    >
      <button
        type="button"
        className={`gcbar ${online ? "on" : "off"}`}
        title="Hover for details"
      >
        <span className={`gc-dot ${online ? "on" : "off"}`} />
        <span className="gc-label">GC</span>

        <span className="gc-scores">
          <span className="gc-team blue">
            <span className="gc-team-name">{gc?.blue?.name || "Blue"}</span>
            <span className="gc-team-score">{gc?.blue?.score ?? 0}</span>
          </span>
          <span className="gc-sep">-</span>
          <span className="gc-team yellow">
            <span className="gc-team-score">{gc?.yellow?.score ?? 0}</span>
            <span className="gc-team-name">{gc?.yellow?.name || "Yellow"}</span>
          </span>
        </span>

        <span className={`gc-cmd ${cmdCls}`} title={command}>{shortCommand(command)}</span>
        <span className="gc-stage" title={gc?.stage}>{shortStage(gc?.stage)}</span>
        <span className="gc-time" title="stage time left">{fmtTimeMs(gc?.stageTimeLeftMs)}</span>
      </button>

      {open ? <GcPopover gc={gc} /> : null}
    </div>
  );
}
