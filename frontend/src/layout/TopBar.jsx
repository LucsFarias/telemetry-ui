/**
 * TopBar.jsx
 * App-wide fixed top bar that appears on every page. Left side shows the current
 * page's title (contributed via <PageHeader/> / usePageHeader). Right
 * side hosts always-on controls: the GAME toggle (locks all robot control while
 * a match is in progress), and page-specific extras (a page can pass a `right`
 * node via usePageHeader). Center hosts the SSL Game-Controller readout, and
 * a small RECORDING pill appears whenever a recording is active.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTelemetry } from "../context/TelemetryProvider.jsx";
import { useHeaderState } from "../context/PageHeaderContext.jsx";
import { GameControllerBar } from "./GameControllerBar.jsx";
import { DEFAULT_THRESHOLDS } from "../lib/defaults.js";
import { apiFetch, lock, unlock, useAuth } from "../lib/api.js";

const YELLOW_CARD_DURATION_MS = 120000;

/**
 * Team password + share links. Watching needs nothing; driving robots, GAME
 * ON, replay, recordings and settings need the password when the backend runs
 * with TELEMETRY_TOKEN.
 */
function AccessPill() {
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [urls, setUrls] = useState([]);

  useEffect(() => {
    if (!open) return;
    apiFetch("/api/share")
      .then((r) => (r.ok ? r.json() : { urls: [] }))
      .then((d) => setUrls(d.urls ?? []))
      .catch(() => setUrls([]));
  }, [open]);

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    const ok = await unlock(password);
    if (ok) {
      setPassword("");
      setOpen(false);
    } else {
      setError("Wrong password");
    }
  };

  const label = !auth.required ? "SHARE" : auth.ok ? "UNLOCKED" : "LOCKED";
  const icon = !auth.required ? "🔗" : auth.ok ? "🔓" : "🔒";
  const tone = !auth.required ? "open" : auth.ok ? "ok" : "locked";

  return (
    <div className="access-control">
      <button
        type="button"
        className={`access-pill ${tone}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={auth.required
          ? (auth.ok ? "Team password accepted on this device" : "View only. Enter the team password to control robots")
          : "Addresses other devices can open"}
      >
        <span aria-hidden="true">{icon}</span> {label}
      </button>
      {open ? (
        <div className="rec-popover access-popover">
          {auth.required ? (
            auth.ok ? (
              <>
                <div className="rec-pop-title">Unlocked</div>
                <div className="rec-pop-meta">This device can control robots and change settings.</div>
                <button type="button" className="access-btn" onClick={() => { lock(); setOpen(false); }}>
                  Lock this device
                </button>
              </>
            ) : (
              <form className="access-form" onSubmit={submit}>
                <div className="rec-pop-title">Team password</div>
                <input
                  type="password"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="password"
                  autoComplete="current-password"
                />
                {error ? <div className="access-error">{error}</div> : null}
                <button type="submit" className="access-btn primary" disabled={!password}>Unlock</button>
              </form>
            )
          ) : (
            <div className="rec-pop-meta">No team password set (TELEMETRY_TOKEN): anyone on the network can control robots.</div>
          )}
          {urls.length ? (
            <div className="access-share">
              <div className="rec-pop-title">Open from another device</div>
              {urls.map((u) => (
                <a key={u} href={u} className="access-url">{u}</a>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function fmtTimeMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const sign = ms < 0 ? "-" : "";
  const abs = Math.abs(Math.round(ms / 1000));
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return `${sign}${m}:${String(s).padStart(2, "0")}`;
}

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

function TeamColorToggle() {
  const { config, gc, setTeam } = useTelemetry();
  const team = config?.team ?? "blue";
  const detected = config?.detectedTeam ?? null;
  const next = team === "blue" ? "yellow" : "blue";
  const gcControlled = !!detected;
  const ourGcTeam = team === "blue" ? gc?.blue : gc?.yellow;
  const activeYellowTimes = ourGcTeam?.yellowCardTimesMs ?? [];
  const nextYellowMs = activeYellowTimes.length ? Math.min(...activeYellowTimes) : null;
  const yellowProgress = nextYellowMs == null
    ? 0
    : Math.max(0, Math.min(100, (nextYellowMs / YELLOW_CARD_DURATION_MS) * 100));

  return (
    <button
      type="button"
      className={`team-toggle ${team} ${gcControlled ? "gc" : "manual"}`}
      onClick={() => !gcControlled && setTeam(next, "manual")}
      title={gcControlled
        ? `RoboCIn color is controlled by Game Controller (${team}).`
        : `Game Controller did not identify RoboCIn. Click to set fallback color (${team}).`}
    >
      <span className={`team-dot ${team}`} />
      ROBOCIN {team.toUpperCase()}
      {nextYellowMs != null ? (
        <span
          className="team-yellow-countdown"
          style={{ "--yellow-progress": `${yellowProgress}%` }}
          title={`${activeYellowTimes.length} active yellow card${activeYellowTimes.length === 1 ? "" : "s"}; next returns in ${fmtTimeMs(nextYellowMs)}`}
        >
          <span>{fmtTimeMs(nextYellowMs)}</span>
        </span>
      ) : null}
      <small>{gcControlled ? "GC" : "MANUAL"}</small>
    </button>
  );
}

function RecordingPill() {
  const { recording, gc } = useTelemetry();
  const [open, setOpen] = useState(false);
  const [logs, setLogs] = useState([]);
  const [busy, setBusy] = useState(false);
  const closeTimer = useRef(null);
  const active = !!recording?.active;

  const refreshLogs = useCallback(async () => {
    try {
      const r = await apiFetch("/api/log/list");
      if (r.ok) setLogs(await r.json());
    } catch {
      setLogs([]);
    }
  }, []);

  useEffect(() => {
    if (open && !active) void refreshLogs();
  }, [open, active, refreshLogs]);
  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);

  const post = async (url, body) => {
    setBusy(true);
    try {
      await apiFetch(url, {
        method: "POST",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const keepOpen = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const closeSoon = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 180);
  };

  const latest = logs[0];
  const blueName = gc?.blue?.name?.trim();
  const yellowName = gc?.yellow?.name?.trim();
  const gcDefaultName = blueName && yellowName ? `${blueName}-vs-${yellowName}` : "";
  const s = Math.floor((recording.durationMs || 0) / 1000);
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return (
    <div
      className={`rec-control ${open ? "open" : ""}`}
      onMouseEnter={keepOpen}
      onMouseLeave={closeSoon}
      onFocus={keepOpen}
      onBlur={closeSoon}
    >
      <button
        type="button"
        className={`rec-pill ${active ? "active" : "idle"}`}
        title={active ? "Recording — hover for stop controls" : "Not recording — hover to start or resume"}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={active ? "rec-dot" : "rec-idle-dot"} />
        {active ? `REC ${mm}:${ss}` : "REC"}
      </button>
      {open ? (
        <div className="rec-popover">
          <div className="rec-pop-title">{active ? "Recording active" : "Recording"}</div>
          {active ? (
            <>
              <div className="rec-pop-meta">{recording.name || "session"} · {mm}:{ss}</div>
              <button className="btn small danger" disabled={busy} onClick={() => post("/api/log/stop")}>Stop recording</button>
            </>
          ) : (
            <>
              <button
                className="btn small primary"
                disabled={busy}
                onClick={() => post("/api/log/start", gcDefaultName ? { name: gcDefaultName } : undefined)}
              >Start new recording</button>
              {latest ? (
                <button className="btn small" disabled={busy} onClick={() => post("/api/log/resume", { id: latest.id })}>
                  Continue latest: {latest.name}
                </button>
              ) : null}
            </>
          )}
          <Link to="/log" className="btn small">Open logs</Link>
        </div>
      ) : null}
    </div>
  );
}

function FleetSummary() {
  const { robots, field, config } = useTelemetry();
  const maxRobots = Math.max(1, Math.min(64, Number(config?.maxRobots) || 16));
  const thresholds = config?.thresholds ?? DEFAULT_THRESHOLDS;
  const team = config?.team ?? "blue";
  const ids = Array.from({ length: maxRobots }, (_, i) => i);
  const onlineCount = ids.filter((id) => robots[id]?.online).length;
  const visibleCount = new Set((field?.robots ?? []).filter((r) => r.team === team).map((r) => r.id)).size;
  const irCount = ids.filter((id) => robots[id]?.online && robots[id]?.irBall).length;
  const lowBatteryCount = ids.filter((id) => {
    const robot = robots[id];
    return robot && robot.battery <= thresholds.batteryWarn;
  }).length;

  return (
    <div className="topbar-fleet" title="Fleet telemetry summary">
      <span className="fleet-chip online" title="Online robots"><span className="dot on" />{onlineCount}/{maxRobots}</span>
      <span className={`fleet-chip ${visibleCount ? "ok" : "warn"}`} title={`RoboCIn robots visible in SSL-Vision (${team})`}>👁 {visibleCount}/{maxRobots}</span>
      <span className={`fleet-chip ${irCount ? "ok" : ""}`} title="Online robots with IR ball detected">💡 {irCount}/{onlineCount || maxRobots}</span>
      <span className={`fleet-chip ${lowBatteryCount ? "warn" : "ok"}`} title="Low battery robots">🪫 {lowBatteryCount}/{maxRobots}</span>
    </div>
  );
}

function fmtClock(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Shown on every page while a recording is replayed: data on screen is NOT live. */
function ReplayModePill({ replay }) {
  return (
    <span
      className={`replay-mode-pill ${replay.playing ? "playing" : "paused"}`}
      title={`Replaying ${replay.name}. Every page shows the recording, not the network. Close it in the replay bar (✕) to go back to live.`}
    >
      <span className="replay-mode-dot" />
      REPLAY
      <small>{replay.playing ? "▶" : "⏸"} {fmtClock(replay.currentMs)}</small>
    </span>
  );
}

function fmtAge(ms) {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}`;
}

/**
 * Subtle per-feed signal-loss chips (GC, Vision), shown while a feed is
 * offline. Live only: a replayed log without that feed must not nag.
 */
function FeedLossChips() {
  const { gc, field, replay, offlineMode } = useTelemetry();
  if (replay?.active || offlineMode) return null;
  const lost = [
    ["GC", gc],
    ["VISION", field],
  ].filter(([, s]) => !s?.online);
  if (!lost.length) return null;
  return (
    <div className="feed-loss">
      {lost.map(([label, s]) => {
        const seen = Number.isFinite(s?.ageMs);
        return (
          <span
            key={label}
            className="feed-loss-chip"
            title={seen ? `No ${label} packets for ${fmtAge(s.ageMs)}` : `No ${label} packets received since the backend started`}
          >
            <span className="feed-loss-dot" />
            {label} {seen ? fmtAge(s.ageMs) : "—"}
          </span>
        );
      })}
    </div>
  );
}

export function TopBar() {
  const { title, right } = useHeaderState();
  const { offlineMode, replay } = useTelemetry();

  return (
    <div className="topbar">
      <div className="topbar-left">
        <div className="topbar-title">{title || "\u00A0"}</div>
        <FeedLossChips />
      </div>
      <div className="topbar-center">
        <GameControllerBar />
      </div>
      <div className="topbar-right">
        <TeamColorToggle />
        <FleetSummary />
        {!offlineMode ? <RecordingPill /> : null}
        {right ? <div className="topbar-slot">{right}</div> : null}
        <AccessPill />
        {replay?.active ? <ReplayModePill replay={replay} /> : null}
        {offlineMode ? (
          <span className="runtime-mode-pill" title="Offline analysis mode: live network capture and robot controls are disabled.">
            ANALYSIS
          </span>
        ) : <GameToggle />}
      </div>
    </div>
  );
}
