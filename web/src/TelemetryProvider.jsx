/**
 * TelemetryProvider.jsx
 * One SSE connection for the whole app. Fetches /api/config once, subscribes to
 * /stream, and exposes { robots, summary, config, connected } via context so both
 * the Overview and per-robot Detail pages share a single stream.
 */

import { createContext, useContext, useEffect, useState } from "react";

const TelemetryContext = createContext(null);

export function TelemetryProvider({ children }) {
  const [robots, setRobots] = useState({}); // { [id]: robotJson }
  const [summary, setSummary] = useState({ packets: 0, errors: 0, robots: 0, online: 0 });
  const [config, setConfig] = useState(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json())
      .then(setConfig)
      .catch(() => {});

    const es = new EventSource("/stream");
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (e) => {
      const state = JSON.parse(e.data);
      const byId = {};
      for (const r of state.robots) byId[r.id] = r;
      setRobots(byId);
      setSummary(state.summary);
      setConnected(true);
    };

    return () => es.close();
  }, []);

  return (
    <TelemetryContext.Provider value={{ robots, summary, config, connected }}>
      {children}
    </TelemetryContext.Provider>
  );
}

export function useTelemetry() {
  const ctx = useContext(TelemetryContext);
  if (!ctx) throw new Error("useTelemetry must be used within <TelemetryProvider>");
  return ctx;
}
