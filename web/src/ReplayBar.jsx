/**
 * ReplayBar.jsx
 * Playback controls rendered below the TopBar whenever a replay is active.
 * Live-only when state.replay === null.
 *
 * Controls: play/pause · jump ±5s · scrubbable timeline · speed selector · close.
 * State comes from the shared SSE stream, so pressing pause on any tab reflects
 * on every other open tab.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { apiFetch } from "./api.js";

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8];

function fmt(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "0:00";
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

async function post(url, body) {
  try {
    await apiFetch(url, {
      method: "POST",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { /* SSE will reconcile on the next tick */ }
}

export function ReplayBar() {
  const { replay } = useTelemetry();
  const [scrubMs, setScrubMs] = useState(null); // if the user is dragging
  const sendingRef = useRef(false);

  const total = replay?.totalMs ?? 0;
  const currentMs = scrubMs != null ? scrubMs : (replay?.currentMs ?? 0);
  const speed = replay?.speed ?? 1;
  const playing = !!replay?.playing;
  const goals = replay?.goals ?? [];

  const onSeek = useCallback((ms) => {
    setScrubMs(ms);
    if (sendingRef.current) return;
    sendingRef.current = true;
    post("/api/replay/seek", { ms }).finally(() => {
      sendingRef.current = false;
    });
  }, []);

  // clear the scrub value once the backend catches up
  useEffect(() => {
    if (scrubMs == null) return;
    if (replay && Math.abs((replay.currentMs ?? 0) - scrubMs) < 200) {
      setScrubMs(null);
    }
  }, [replay, scrubMs]);

  useEffect(() => {
    if (!replay) return;
    const isTyping = (el) => {
      if (el?.classList?.contains("replay-scrub")) return false;
      const tag = el?.tagName?.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || el?.isContentEditable;
    };
    const onKeyDown = (e) => {
      if (isTyping(e.target)) return;
      if (e.code === "Space") {
        e.preventDefault();
        post(replay.playing ? "/api/replay/pause" : "/api/replay/play");
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        onSeek(Math.max(0, currentMs - 5000));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        onSeek(Math.min(total, currentMs + 5000));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [currentMs, onSeek, replay, total]);

  if (!replay) return null;

  return (
    <div className="replay-bar">
      <button
        className="replay-btn primary"
        onClick={() => post(playing ? "/api/replay/pause" : "/api/replay/play")}
        title={playing ? "Pause" : "Play"}
      >
        {playing ? "⏸" : "▶"}
      </button>
      <button
        className="replay-btn"
        onClick={() => onSeek(Math.max(0, currentMs - 5000))}
        title="-5 s"
      >⏪</button>
      <button
        className="replay-btn"
        onClick={() => onSeek(Math.min(total, currentMs + 5000))}
        title="+5 s"
      >⏩</button>

      <span className="replay-time">{fmt(currentMs)}</span>
      <div className="replay-timeline">
        <input
          className="replay-scrub"
          type="range"
          min={0}
          max={Math.max(total, 1)}
          step={100}
          value={currentMs}
          onChange={(e) => onSeek(Number(e.target.value))}
        />
        {goals.map((goal, i) => {
          const pct = total > 0 ? Math.max(0, Math.min(100, (goal.ms / total) * 100)) : 0;
          return (
            <button
              key={`${goal.team}-${goal.ms}-${i}`}
              type="button"
              className={`replay-goal-marker ${goal.team}`}
              style={{ left: `${pct}%` }}
              title={`${goal.label} at ${fmt(goal.ms)}`}
              onClick={() => onSeek(goal.ms)}
            >
              ⚽
            </button>
          );
        })}
      </div>
      <span className="replay-time">{fmt(total)}</span>

      <select
        className="replay-speed"
        value={speed}
        onChange={(e) => post("/api/replay/speed", { speed: Number(e.target.value) })}
        title="Playback speed"
      >
        {SPEEDS.map((s) => (
          <option key={s} value={s}>{s}×</option>
        ))}
      </select>

      <span className="replay-name" title={replay.sourceId}>{replay.name}</span>

      <button
        className="replay-btn danger"
        onClick={() => post("/api/replay/unload")}
        title="Close replay and return to live"
      >✕</button>
    </div>
  );
}
