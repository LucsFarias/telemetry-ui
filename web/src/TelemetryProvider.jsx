/**
 * TelemetryProvider.jsx
 * One SSE connection for the whole app. Fetches /api/config once, subscribes to
 * /stream, and exposes { robots, summary, config, connected } via context so both
 * the Overview and per-robot Detail pages share a single stream.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "./api.js";

const TelemetryContext = createContext(null);

const HISTORY_LEN = 300; // fallback without samples: ~30 s at 10 Hz
export const HISTORY_WINDOW_MS = 30_000;
const HISTORY_MAX = 6000; // 30 s at 200 Hz, hard cap per robot

/** Keep the last HISTORY_WINDOW_MS of samples (by sample time), capped. */
function trimHistory(buf) {
  if (!buf.length) return;
  const newest = buf[buf.length - 1].t;
  let drop = 0;
  while (drop < buf.length && newest - buf[drop].t > HISTORY_WINDOW_MS) drop++;
  drop = Math.max(drop, buf.length - HISTORY_MAX);
  if (drop > 0) buf.splice(0, drop);
}

/** Samples of `hist` within the last `ms` (by sample time). */
export function recentHistory(hist, ms) {
  if (!hist?.length) return [];
  const newest = hist[hist.length - 1].t;
  let i = hist.length;
  while (i > 0 && newest - hist[i - 1].t <= ms) i--;
  return hist.slice(i);
}

export function TelemetryProvider({ children }) {
  const [robots, setRobots] = useState({}); // { [id]: robotJson }
  const [summary, setSummary] = useState({ packets: 0, errors: 0, robots: 0, online: 0 });
  const [field, setField] = useState(null); // SSL-Vision field snapshot
  const [gc, setGc] = useState(null);       // SSL Game-Controller snapshot
  const [recording, setRecording] = useState({ active: false, id: null, name: "", durationMs: 0, bytes: 0 });
  const [replay, setReplay] = useState(null); // ReplayStatus | null
  const [gameOn, setGameOn] = useState(false); // when true, controls are locked
  const [runtimeMode, setRuntimeMode] = useState("live");
  const [config, setConfig] = useState(null);
  const [connected, setConnected] = useState(false);

  // rolling per-robot history (kept in a ref; components re-render via `robots`)
  const historyRef = useRef({}); // { [id]: Array<{ t, r }> }
  const historySourceRef = useRef("live");

  const reloadConfig = useCallback(
    () =>
      apiFetch("/api/config")
        .then((r) => r.json())
        .then((next) => {
          setConfig(next);
          setRuntimeMode(next.runtimeMode === "offline" ? "offline" : "live");
        })
        .catch(() => {}),
    [],
  );

  useEffect(() => {
    reloadConfig();

    const es = new EventSource("/stream");
    // Frames are parsed and folded into history as they arrive (cheap), but the
    // React state is applied at most once per animation frame, from the newest
    // frame. Rendering every SSE frame let a slow render (GC pause, busy page)
    // build a backlog the page never caught up with until a reload.
    let pending = null;
    let raf = 0;
    const apply = () => {
      raf = 0;
      const state = pending;
      pending = null;
      if (!state) return;
      const byId = {};
      for (const r of state.robots) byId[r.id] = r;
      setRobots(byId);
      setSummary(state.summary);
      setField(state.field ?? null);
      setGc(state.gameController ?? null);
      setRecording(state.recording ?? { active: false, id: null, name: "", durationMs: 0, bytes: 0 });
      setReplay(state.replay ?? null);
      setGameOn(!!state.gameOn);
      setRuntimeMode(state.runtimeMode === "offline" ? "offline" : "live");
      setConfig((prev) => {
        const team = state.team ?? prev?.team ?? "blue";
        const teamMode = state.teamMode ?? prev?.teamMode ?? "auto";
        const detectedTeam = state.detectedTeam ?? null;
        if (
          prev &&
          prev.team === team &&
          prev.teamMode === teamMode &&
          prev.detectedTeam === detectedTeam
        ) {
          return prev;
        }
        return {
          ...(prev ?? {}),
          team,
          teamMode,
          detectedTeam,
        };
      });
      setConnected(true);
    };
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (e) => {
      let state;
      try {
        state = JSON.parse(e.data);
      } catch {
        return; // a truncated frame must not kill the whole stream handler
      }
      const replayState = state.replay ?? null;
      // epoch changes on every replay open/seek/stop: the timeline jumped, so
      // the old history would mix two moments of the recording
      const sourceKey = replayState?.active ? `replay:${replayState.sourceId}:${replayState.epoch ?? 0}` : "live";
      const holdHistory = !!(replayState?.active && !replayState.playing);
      if (historySourceRef.current !== sourceKey) {
        historySourceRef.current = sourceKey;
        historyRef.current = {};
      }
      if (Array.isArray(state.samples)) {
        // full-rate history: every feedback packet the backend saw since the
        // previous frame (see registry.ts sample ring)
        // Each updated robot gets a NEW array: consumers memoize on the history
        // reference (useMemo([hist])), and in-place push left them frozen.
        const fresh = {};
        for (const s of state.samples) {
          const buf = fresh[s.id] ?? (fresh[s.id] = [...(historyRef.current[s.id] ?? [])]);
          const last = buf[buf.length - 1];
          if (last && s.t < last.t) continue; // stale frame from before a jump
          buf.push({ t: s.t, r: s, key: s.seq });
        }
        for (const [id, buf] of Object.entries(fresh)) {
          trimHistory(buf);
          historyRef.current[id] = buf;
        }
      }
      else for (const r of state.robots) {
        const buf = historyRef.current[r.id] ?? (historyRef.current[r.id] = []);
        // While replay is paused the backend keeps streaming the same current
        // replay frame. Keep one sample for newly visible robots, but do not
        // append duplicate paused frames; Robot detail charts should hold.
        // The SSE pushes at 10 Hz regardless of how often the robot reports, so
        // only append when this is a NEW feedback packet (feedback_count /
        // robot clock changed). Otherwise charts got flat duplicate steps and
        // kept "drawing" an offline robot's last value.
        const sampleKey = r.feedbackCount || r.robotTimeUs ? `${r.feedbackCount}:${r.robotTimeUs}` : null;
        const last = buf[buf.length - 1];
        const duplicate = sampleKey !== null && last?.key === sampleKey;
        if ((!holdHistory || buf.length === 0) && !duplicate) {
          // new array (not push) so memoized consumers see the change
          historyRef.current[r.id] = [...buf, { t: replayState?.active ? replayState.currentMs : state.ts, r, key: sampleKey }].slice(-HISTORY_LEN);
        }
      }
      pending = state;
      if (!raf) raf = requestAnimationFrame(apply);
    };

    return () => {
      if (raf) cancelAnimationFrame(raf);
      es.close();
    };
  }, [reloadConfig]);

  const getHistory = useCallback((id) => historyRef.current[id] ?? [], []);

  const setGameOnRemote = useCallback(async (next) => {
    // optimistic: flip the UI immediately, then reconcile via /api/config
    setGameOn(next);
    try {
      await apiFetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gameOn: !!next }),
      });
      await reloadConfig();
    } catch {
      /* the next SSE tick will restore truth if the POST failed */
    }
  }, [reloadConfig]);

  const setTeamRemote = useCallback(async (team, teamMode = "manual") => {
    setConfig((prev) => ({ ...(prev ?? {}), team, teamMode }));
    try {
      await apiFetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ team, teamMode }),
      });
      await reloadConfig();
    } catch {
      /* next SSE/config refresh will restore truth if the POST failed */
    }
  }, [reloadConfig]);

  const value = useMemo(
    () => ({
      robots,
      summary,
      field,
      gc,
      recording,
      replay,
      gameOn,
      runtimeMode,
      offlineMode: runtimeMode === "offline",
      setGameOn: setGameOnRemote,
      config,
      connected,
      getHistory,
      reloadConfig,
      setTeam: setTeamRemote,
    }),
    [robots, summary, field, gc, recording, replay, gameOn, runtimeMode, setGameOnRemote, config, connected, getHistory, reloadConfig, setTeamRemote],
  );

  return (
    <TelemetryContext.Provider value={value}>
      {children}
    </TelemetryContext.Provider>
  );
}

export function useTelemetry() {
  const ctx = useContext(TelemetryContext);
  if (!ctx) throw new Error("useTelemetry must be used within <TelemetryProvider>");
  return ctx;
}
