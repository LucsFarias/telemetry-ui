/**
 * useTelemetry.js
 * The only networking in the app: fetch the config once, then subscribe to the
 * SSE /stream. EventSource reconnects automatically. State updates on each push
 * (~10 Hz); 16 small cards handle that comfortably.
 */

import { useEffect, useState } from "react";

export function useTelemetry() {
  const [robots, setRobots] = useState({}); // { [id]: robotJson }
  const [summary, setSummary] = useState({
    packets: 0,
    errors: 0,
    robots: 0,
    online: 0,
  });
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

  return { robots, summary, config, connected };
}
