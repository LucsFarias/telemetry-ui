/**
 * Network.jsx
 * "This robot is on, why isn't it in the UI?"
 *
 * One table of Raspberries (each robot's Wi-Fi bridge), merged by the backend
 * from: feedback actually arriving, the shared robot_table.json cache
 * (ssl-pi src/namingResolution.py), and a light ssh-port probe. Each row says
 * in plain words what is wrong and the command that fixes it.
 *
 *   sending  -> fine
 *   silent   -> Pi is on, nothing relayed: pythonForwarder.service not running
 *   down     -> Pi off / booting / not on this Wi-Fi
 *   rejected -> packets arrive but are not valid robot feedback
 *
 * Rescan = re-join multicast + sweep x.x.x.100-199 for Pis nobody knew about.
 * Multicast internals live under "Advanced".
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePageHeader } from "../context/PageHeaderContext.jsx";
import { apiFetch } from "../lib/api.js";

const POLL_MS = 1000;
const SSH_USER = "rc-ssl";
const FORWARDER = "pythonForwarder.service";

function age(ms) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

const STATE = {
  sending:  { label: "Sending",            cls: "ok" },
  lossy:    { label: "Sending, lossy",     cls: "warn" },
  silent:   { label: "On, not relaying",   cls: "warn" },
  rejected: { label: "Bad packets",        cls: "warn" },
  down:     { label: "Off / unreachable",  cls: "off" },
  unknown:  { label: "Checking…",          cls: "off" },
};

const STREAM_LABEL = {
  telemetry: "Robot feedback",
  vision: "SSL-Vision",
  gameController: "Game Controller",
  control: "Control (observed)",
};

const startCmd = (ip) => `ssh -t ${SSH_USER}@${ip} "sudo systemctl start ${FORWARDER}"`;

function CopyCmd({ cmd }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the text is still selectable */
    }
  };
  return (
    <div className="net-cmd">
      <code>{cmd}</code>
      <button className="btn small subtle" type="button" onClick={copy}>{copied ? "copied" : "copy"}</button>
    </div>
  );
}

/** What is wrong with this Pi, in one sentence, plus the fix if we know it. */
function Explain({ pi }) {
  if (pi.state === "silent") {
    return (
      <div className="net-explain">
        <span>
          The Pi answers on the network but relays no feedback, so the <b>forwarder is not running</b>
          {pi.robotId != null ? <> (robot #{pi.robotId})</> : null}. Start it:
        </span>
        <CopyCmd cmd={startCmd(pi.ip)} />
        <span className="net-muted">
          If it is <i>disabled</i> it will stop again after a reboot:{" "}
          <code>sudo systemctl enable {FORWARDER}</code>
        </span>
      </div>
    );
  }
  if (pi.state === "lossy") {
    return (
      <div className="net-explain">
        <span>
          Most packets are lost on Wi-Fi: expect gaps and the robot blinking offline.
        </span>
        <span className="net-muted" title="Wi-Fi multicast is sent at a low rate and never retried, so weak links lose it first">
          Try the robot closer to the AP, or swap Pis to see if the loss follows the Pi.
        </span>
      </div>
    );
  }
  if (pi.state === "down") {
    return <div className="net-explain net-muted">Pi is off, still booting, or connected to another Wi-Fi/AP.</div>;
  }
  if (pi.state === "rejected") {
    return <div className="net-explain">{pi.reason ?? "Packets arrive but are not robot feedback."}</div>;
  }
  return null;
}

export default function Network() {
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [ipInput, setIpInput] = useState("");
  const [checking, setChecking] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch("/api/network/status");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setStatus(await r.json());
      setLoadError(null);
    } catch (e) {
      setLoadError(e.message);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const rescan = useCallback(async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await apiFetch("/api/network/rescan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setMsg({ level: "ok", text: `Rescan done: ${j.found} Raspberr${j.found === 1 ? "y" : "ies"} answered on the network.` });
      await load();
    } catch (e) {
      setMsg({ level: "bad", text: `Rescan failed: ${e.message}` });
    } finally {
      setBusy(false);
    }
  }, [load]);

  const checkIp = useCallback(async (e) => {
    e.preventDefault();
    const ip = ipInput.trim();
    if (!ip) return;
    setChecking(true);
    setMsg(null);
    try {
      const r = await apiFetch("/api/network/ping", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ip }),
      });
      const j = await r.json();
      if (j.error) setMsg({ level: "bad", text: j.error });
      else if (j.feedback && j.feedback.ageMs < 3000) setMsg({ level: "ok", text: `${j.ip} is robot #${j.feedback.lastId} and its feedback is arriving.` });
      else if (j.reachable) setMsg({ level: "warn", text: `${j.ip} is on but sends no feedback. It is now listed below with the fix.` });
      else setMsg({ level: "bad", text: `${j.ip} does not answer: off, booting, or on another network.` });
      await load();
    } catch (err) {
      setMsg({ level: "bad", text: err.message });
    } finally {
      setChecking(false);
    }
  }, [ipInput, load]);

  const sweeping = busy || status?.sweeping;
  const right = useMemo(
    () => (
      <button className="btn primary" type="button" onClick={rescan} disabled={sweeping} title="Re-join multicast and look for Raspberries on .100–.199">
        {sweeping ? "Scanning…" : "⟳ Rescan"}
      </button>
    ),
    [rescan, sweeping],
  );
  usePageHeader({ title: "Network", right });

  const pis = status?.raspberries ?? [];
  const streams = status?.streams ?? {};
  const counts = pis.reduce((acc, p) => ({ ...acc, [p.state]: (acc[p.state] ?? 0) + 1 }), {});

  // two Pis claiming the same robot id right now
  const liveIds = new Map();
  for (const p of pis) {
    if ((p.state === "sending" || p.state === "lossy") && p.robotId != null) liveIds.set(p.robotId, (liveIds.get(p.robotId) ?? 0) + 1);
  }

  return (
    <div className="net">
      {loadError ? <div className="net-banner bad">Backend unreachable: {loadError}</div> : null}
      {msg ? <div className={`net-banner ${msg.level}`}>{msg.text}</div> : null}

      <div className="net-summary">
        <span className="net-pill ok">{counts.sending ?? 0} sending</span>
        {counts.lossy ? <span className="net-pill warn">{counts.lossy} lossy</span> : null}
        <span className={`net-pill ${counts.silent ? "warn" : "off"}`}>{counts.silent ?? 0} on, not relaying</span>
        <span className="net-pill off">{counts.down ?? 0} off</span>
        {counts.rejected ? <span className="net-pill warn">{counts.rejected} bad packets</span> : null}
        <form className="net-ping" onSubmit={checkIp}>
          <input
            type="text"
            placeholder="check an IP: .124"
            value={ipInput}
            onChange={(e) => setIpInput(e.target.value)}
            spellCheck={false}
          />
          <button className="btn small" type="submit" disabled={checking || !ipInput.trim()}>
            {checking ? "…" : "Check"}
          </button>
        </form>
      </div>

      <section className="settings-card net-card">
        {pis.length === 0 ? (
          <div className="net-empty">
            No Raspberry seen yet. Press <b>Rescan</b> to look for Pis on the robot network, or check one IP above.
          </div>
        ) : (
          <table className="report-table net-table">
            <thead>
              <tr>
                <th>Robot</th>
                <th>Raspberry</th>
                <th>Status</th>
                <th>Last feedback / rate</th>
                <th>Network</th>
                <th>What to do</th>
              </tr>
            </thead>
            <tbody>
              {pis.map((p) => {
                const st = STATE[p.state] ?? STATE.unknown;
                const live = p.state === "sending" || p.state === "lossy";
                const dup = live && p.robotId != null && liveIds.get(p.robotId) > 1;
                return (
                  <tr key={p.ip} className={`pi-row ${p.state}`}>
                    <td className="net-robot">
                      {p.robotId != null ? `#${p.robotId}` : "?"}
                      {p.idSource === "cache" ? <span className="net-muted" title={`last seen ${p.lastSeen}`}> (cached)</span> : null}
                    </td>
                    <td>{p.ip}</td>
                    <td>
                      <span className={`net-pill ${st.cls}`}>{st.label}</span>
                      {dup ? <span className="net-pill warn" title="Another Raspberry reports the same robot id">duplicate id</span> : null}
                      {p.ids.length > 1 ? <span className="net-pill off" title="This Pi reported several ids: main board swapped">ids {p.ids.join(", ")}</span> : null}
                    </td>
                    <td>
                      {live ? age(p.feedbackAgeMs) : p.lastSeen ?? age(p.feedbackAgeMs)}
                      {live && p.rateHz != null ? (
                        <div className={p.state === "lossy" ? "net-rate warn" : "net-rate"}>{p.rateHz} / {p.expectedHz} pkt/s</div>
                      ) : null}
                    </td>
                    <td className="net-muted">
                      {p.up === true ? (p.rttMs != null ? `up · ${p.rttMs} ms` : "up") : p.up === false ? "no answer" : "—"}
                    </td>
                    <td className="net-action">
                      {p.state === "sending" && !dup ? <span className="net-muted">—</span> : <Explain pi={p} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <details className="settings-card net-card net-advanced">
        <summary>Advanced: multicast streams</summary>
        <table className="report-table net-table">
          <thead>
            <tr>
              <th>Stream</th>
              <th>Group</th>
              <th>Listening on</th>
              <th>Packets</th>
              <th>Last packet</th>
              <th>Rejoins</th>
              <th>Error</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(STREAM_LABEL).map(([key, label]) => {
              const s = streams[key];
              if (!s) return null;
              if (s.error) {
                return (
                  <tr key={key}>
                    <td>{label}</td>
                    <td colSpan={5}>—</td>
                    <td className="bad">{s.error}</td>
                  </tr>
                );
              }
              const live = s.ageMs != null && s.ageMs < 3000;
              return (
                <tr key={key}>
                  <td><span className={`dot ${live ? "on" : "off"}`} /> {label}</td>
                  <td>{s.group}:{s.port}</td>
                  <td>{s.joined.join(", ") || "—"}{s.mode === "auto" ? " (auto)" : ""}</td>
                  <td>{s.packets}</td>
                  <td>{age(s.ageMs)}</td>
                  <td>{s.rejoins}</td>
                  <td className={s.lastError ? "bad" : ""}>{s.lastError ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="net-muted net-foot" title={status?.robotTable?.path}>
          id ↔ Raspberry cache: generated/namingResolution/robot_table.json (shared with namingResolution.py)
          {status?.robotTable?.error ? <span className="bad"> · write failed: {status.robotTable.error}</span> : null}
        </div>
      </details>
    </div>
  );
}
