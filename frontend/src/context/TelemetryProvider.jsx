/**
 * TelemetryProvider.jsx
 * One SSE connection for the whole app. Fetches /api/config once, subscribes to
 * /stream, and exposes { robots, summary, config, connected } via context so both
 * the Overview and per-robot Detail pages share a single stream.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../lib/api.js";

const TelemetryContext = createContext(null);

export const HISTORY_WINDOW_MS = 30_000;
const HISTORY_MAX = 6000; // 30 s at 200 Hz, hard cap per robot

// Buffers are trimmed in place only once they run this far past the window or
// the cap, so the O(n) splice happens every few seconds instead of every frame.
const TRIM_SLACK_MS = 3000;
const TRIM_SLACK_SAMPLES = 600;
const EMPTY_HISTORY = Object.freeze([]);

/** Index of the first sample within the last HISTORY_WINDOW_MS (by sample time), capped. */
function windowStart(buf) {
  if (!buf.length) return 0;
  const newest = buf[buf.length - 1].t;
  let i = 0;
  while (i < buf.length && newest - buf[i].t > HISTORY_WINDOW_MS) i++;
  return Math.max(i, buf.length - HISTORY_MAX);
}

/** Drop old samples in place, but only past the slack (see TRIM_SLACK_*). */
function trimHistory(buf) {
  if (!buf.length) return;
  const overCap = buf.length > HISTORY_MAX + TRIM_SLACK_SAMPLES;
  const overAge = buf[buf.length - 1].t - buf[0].t > HISTORY_WINDOW_MS + TRIM_SLACK_MS;
  if (overCap || overAge) buf.splice(0, windowStart(buf));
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

  // Rolling per-robot history (kept in a ref; components re-render via `robots`).
  // The buffers are appended in place on every SSE frame; getHistory() hands out
  // a copy made at most once per change, and only for the robots actually read
  // (copying all 16 buffers of up to 6000 samples on every frame was the cost).
  const historyRef = useRef({}); // { [id]: Array<{ t, r, key }> }, mutable
  const versionRef = useRef({}); // { [id]: number }, bumped on every append
  const snapshotRef = useRef({}); // { [id]: { version, hist } }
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
        versionRef.current = {};
        snapshotRef.current = {};
      }
      const byId = {};
      for (const r of state.robots) byId[r.id] = r;
      const bufFor = (id) => historyRef.current[id] ?? (historyRef.current[id] = []);
      const bump = (id) => { versionRef.current[id] = (versionRef.current[id] ?? 0) + 1; };
      if (Array.isArray(state.samples)) {
        // full-rate history: every feedback packet the backend saw since the
        // previous frame (see registry.ts sample ring)
        const touched = new Set();
        for (const s of state.samples) {
          const buf = bufFor(s.id);
          const last = buf[buf.length - 1];
          if (last && s.t < last.t) continue; // stale frame from before a jump
          buf.push({ t: s.t, r: s, key: s.seq });
          touched.add(s.id);
        }
        for (const id of touched) {
          trimHistory(historyRef.current[id]);
          bump(id);
        }
      }
      else for (const r of state.robots) {
        const buf = bufFor(r.id);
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
          buf.push({ t: replayState?.active ? replayState.currentMs : state.ts, r, key: sampleKey });
          trimHistory(buf);
          bump(r.id);
        }
      }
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

    return () => es.close();
  }, [reloadConfig]);

  // A new array only when the robot's history changed since the last read, so
  // consumers memoizing on the reference (useMemo([hist])) still see updates.
  const getHistory = useCallback((id) => {
    const buf = historyRef.current[id];
    if (!buf?.length) return EMPTY_HISTORY;
    const version = versionRef.current[id] ?? 0;
    const snap = snapshotRef.current[id];
    if (snap && snap.version === version) return snap.hist;
    const hist = buf.slice(windowStart(buf)); // the trim slack stays out of view
    snapshotRef.current[id] = { version, hist };
    return hist;
  }, []);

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
