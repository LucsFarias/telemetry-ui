/**
 * Log.jsx
 * Recording + replay page. Lets the user:
 *   - start / stop a recording of every incoming vision + referee + telemetry
 *     packet into a .rlog file on the server (ssl-go-tools compatible).
 *   - browse existing recordings, download them, delete them.
 *
 * Replay hooks (playback controls) are separate: the TopBar renders them when
 * a replay is loaded, so recordings appear here and replays are controlled
 * globally.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTelemetry } from "../context/TelemetryProvider.jsx";
import { usePageHeader } from "../context/PageHeaderContext.jsx";
import { apiFetch } from "../lib/api.js";

function fmtBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
function fmtDuration(ms) {
  if (ms == null) return "—";
  if (!Number.isFinite(ms) || ms <= 0) return "0s";
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  if (h > 0) return `${h}h ${m % 60}m ${s % 60}s`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}
function fmtWhen(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  return d.toLocaleString();
}

export default function Log() {
  const navigate = useNavigate();
  const { recording, gameOn, gc, offlineMode } = useTelemetry();
  const [list, setList] = useState([]);
  const [name, setName] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [editingName, setEditingName] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const importRef = useRef(null);

  // when the Game-Controller reports both team names, offer "blue-vs-yellow" as
  // the default recording name (the backend prefixes the date -> date_blue-vs-yellow)
  const blueName = gc?.blue?.name?.trim();
  const yellowName = gc?.yellow?.name?.trim();
  const gcDefaultName = blueName && yellowName ? `${blueName}-vs-${yellowName}` : "";

  const refresh = useCallback(async () => {
    try {
      const r = await apiFetch("/api/log/list");
      setList(await r.json());
    } catch (e) {
      setError(`list failed: ${e.message}`);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  // refresh the list whenever a recording starts/stops
  useEffect(() => { refresh(); }, [recording.active, refresh]);

  const start = async () => {
    setBusy(true); setError("");
    try {
      await apiFetch("/api/log/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() || gcDefaultName || undefined }),
      });
    } catch (e) {
      setError(`start failed: ${e.message}`);
    } finally { setBusy(false); }
  };
  const stop = async () => {
    setBusy(true); setError("");
    try {
      await apiFetch("/api/log/stop", { method: "POST" });
    } catch (e) {
      setError(`stop failed: ${e.message}`);
    } finally { setBusy(false); }
  };
  const del = async (id) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const r = await apiFetch(`/api/log/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `delete failed (${r.status})`);
      }
      setConfirmDeleteId(null);
      await refresh();
    } catch (e) {
      setError(`delete failed: ${e.message}`);
    } finally { setBusy(false); }
  };
  const startRename = (file) => {
    setConfirmDeleteId(null);
    setEditingId(file.id);
    setEditingName(file.name || "");
    setError("");
  };
  const cancelRename = () => {
    setEditingId(null);
    setEditingName("");
  };
  const saveRename = async (id) => {
    const nextName = editingName.trim();
    if (!nextName) { setError("name is required"); return; }
    setBusy(true); setError("");
    try {
      const r = await apiFetch(`/api/log/rename/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nextName }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `rename failed (${r.status})`);
      }
      cancelRename();
      await refresh();
    } catch (e) {
      setError(`rename failed: ${e.message}`);
    } finally { setBusy(false); }
  };
  const trimProgress = async (id) => {
    if (!confirm("Trim this recording in-place to remove periods where Game Controller time is not progressing? A .backup copy will be created before trimming.")) return;
    setBusy(true); setError("");
    try {
      const r = await apiFetch(`/api/log/trim-progress/${encodeURIComponent(id)}`, { method: "POST" });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `trim failed (${r.status})`);
      }
      await refresh();
    } catch (e) {
      setError(`trim failed: ${e.message}`);
    } finally { setBusy(false); }
  };
  const restoreBackup = async (id) => {
    if (!confirm("Restore this recording from its .backup copy? The current trimmed file will be replaced.")) return;
    setBusy(true); setError("");
    try {
      const r = await apiFetch(`/api/log/restore-backup/${encodeURIComponent(id)}`, { method: "POST" });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `restore failed (${r.status})`);
      }
      await refresh();
    } catch (e) {
      setError(`restore failed: ${e.message}`);
    } finally { setBusy(false); }
  };
  const exportSsl = async (id) => {
    setBusy(true); setError("");
    try {
      const r = await apiFetch(`/api/log/export-ssl/${encodeURIComponent(id)}`, { method: "POST" });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `export failed (${r.status})`);
      }
      await refresh();
    } catch (e) {
      setError(`export failed: ${e.message}`);
    } finally { setBusy(false); }
  };
  const exportCsv = async (id) => {
    setBusy(true); setError("");
    try {
      const r = await apiFetch(`/api/log/export-csv/${encodeURIComponent(id)}`, { method: "POST" });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `export failed (${r.status})`);
      }
      await refresh();
    } catch (e) {
      setError(`CSV export failed: ${e.message}`);
    } finally { setBusy(false); }
  };
  const openFolder = async () => {
    setError("");
    try {
      const r = await apiFetch("/api/log/open-folder", { method: "POST" });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `open failed (${r.status})`);
      }
    } catch (e) {
      setError(`open folder failed: ${e.message}`);
    }
  };
  const importSslLog = async (file) => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const r = await apiFetch("/api/log/import-ssl", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name),
        },
        body: await file.arrayBuffer(),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `import failed (${r.status})`);
      }
      await refresh();
    } catch (e) {
      setError(`import failed: ${e.message}`);
    } finally {
      setBusy(false);
      if (importRef.current) importRef.current.value = "";
    }
  };
  const replayNow = async (id, name) => {
    setConfirmDeleteId(null);
    setError("");
    if (gameOn && !offlineMode) { setError("cannot replay while the game is on"); return; }
    try {
      const r = await apiFetch("/api/replay/load", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, name, autoplay: true }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        setError(body.error || `replay failed (${r.status})`);
        return;
      }
      navigate("/game");
    } catch (e) {
      setError(`replay failed: ${e.message}`);
    }
  };

  usePageHeader({
    title: "Recordings",
  });

  return (
    <div className="log-page">
      {!offlineMode ? (
        <section className="log-card">
          <h2>Live recording</h2>
          <div className="log-row">
            <input
              type="text"
              value={name}
              placeholder={gcDefaultName || "Session name (optional)"}
              onChange={(e) => setName(e.target.value)}
              disabled={recording.active}
            />
            {recording.active ? (
              <button className="btn danger" onClick={stop} disabled={busy}>■ Stop</button>
            ) : (
              <button className="btn primary" onClick={start} disabled={busy}>● Start recording</button>
            )}
          </div>
          {recording.active ? (
            <div className="log-live">
              <span className="rec-dot" />
              <span>{recording.name || "session"}</span>
              <span className="log-live-time">{fmtDuration(recording.durationMs)}</span>
              <span className="log-live-size">{fmtBytes(recording.bytes)}</span>
            </div>
          ) : null}
        </section>
      ) : null}
      {error ? <div className="log-error">{error}</div> : null}

      <section className="log-card">
        <div className="log-section-head">
          <h2>Past recordings <span className="log-count">({list.length})</span></h2>
          <div className="log-section-actions">
            <input
              ref={importRef}
              type="file"
              accept=".log,.gz,.log.gz"
              className="hidden-file-input"
              onChange={(e) => importSslLog(e.target.files?.[0])}
            />
            <button className="btn small" onClick={() => importRef.current?.click()} type="button" disabled={busy}>Import SSL log</button>
            {!offlineMode ? <button className="btn small subtle" onClick={openFolder} type="button">Open logs folder</button> : null}
          </div>
        </div>
        {list.length === 0 ? (
          <div className="log-empty">No recordings yet.</div>
        ) : (
          <table className="log-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Started</th>
                <th className="num">Duration</th>
                <th className="num">Size</th>
                <th className="num">Packets</th>
                <th className="actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {list.map((f) => (
                <tr key={f.id}>
                  <td className="log-name" title={f.id}>
                    {editingId === f.id ? (
                      <input
                        className="log-rename-input"
                        value={editingName}
                        autoFocus
                        onChange={(e) => setEditingName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveRename(f.id);
                          if (e.key === "Escape") cancelRename();
                        }}
                      />
                    ) : (
                      <button className="log-name-edit" onClick={() => startRename(f)} title="Rename recording">
                        {f.name}
                      </button>
                    )}
                  </td>
                  <td>{fmtWhen(f.createdAt)}</td>
                  <td className="num">{fmtDuration(f.durationMs)}</td>
                  <td className="num">{fmtBytes(f.bytes)}</td>
                  <td className="num">
                    {f.packets ? (
                      <span className="pkt-summary" title={
                        `vision: ${f.packets.vision ?? 0}\n`
                        + `referee: ${f.packets.referee ?? 0}\n`
                        + `feedback: ${f.packets.feedback ?? 0}\n`
                        + `command: ${f.packets.command ?? 0}`
                        + (f.packets.other ? `\nother: ${f.packets.other}` : "")
                      }>
                        <span className="pkt-chip vision">v {f.packets.vision ?? 0}</span>
                        <span className="pkt-chip referee">r {f.packets.referee ?? 0}</span>
                        <span className="pkt-chip feedback">f {f.packets.feedback ?? 0}</span>
                        <span className="pkt-chip command">c {f.packets.command ?? 0}</span>
                      </span>
                    ) : "—"}
                  </td>
                  <td className="actions">
                    {editingId === f.id ? (
                      <>
                        <button className="btn small primary" onClick={() => saveRename(f.id)} disabled={busy}>Save</button>
                        <button className="btn small" onClick={cancelRename} disabled={busy}>Cancel</button>
                      </>
                    ) : (
                      <>
                        <button
                          className="btn small primary log-action-btn"
                          onClick={() => replayNow(f.id, f.name)}
                          disabled={gameOn && !offlineMode}
                          title={gameOn && !offlineMode ? "Locked while the game is on" : "Replay this recording"}
                        >▶ Replay</button>
                        <a className="btn small log-action-btn" href={`/api/log/download/${encodeURIComponent(f.id)}`}>Download</a>
                        {f.packets?.feedback ? (
                          <button
                            className="btn small log-action-btn"
                            onClick={() => navigate(`/testing?log=${encodeURIComponent(f.id)}`)}
                            title="Commanded × real metrics for this recording"
                          >Metrics</button>
                        ) : null}
                        {f.hasBackup ? (
                          <button className="btn small recover log-action-btn" onClick={() => restoreBackup(f.id)} disabled={busy} title={`Restore backup${f.backupBytes ? ` (${fmtBytes(f.backupBytes)})` : ""}`}>Recover</button>
                        ) : f.isTrimmed ? (
                          <button className="btn small recover log-action-btn" disabled title="No backup is available for this trimmed recording">Recover</button>
                        ) : (
                          <button className="btn small trim log-action-btn" onClick={() => trimProgress(f.id)} disabled={busy}>Trim</button>
                        )}
                        {f.hasSslLog ? (
                          <a className="btn small subtle log-action-btn" href={`/api/log/download-ssl/${encodeURIComponent(f.id)}`} title={`Download SSL LogPlayer file${f.sslLogBytes ? ` (${fmtBytes(f.sslLogBytes)})` : ""}`}>SSL log</a>
                        ) : (
                          <button className="btn small log-action-btn" onClick={() => exportSsl(f.id)} disabled={busy}>Export SSL</button>
                        )}
                        {f.hasCsv ? (
                          <a className="btn small subtle log-action-btn" href={`/api/log/download-csv/${encodeURIComponent(f.id)}`} title={`Download CSV file${f.csvBytes ? ` (${fmtBytes(f.csvBytes)})` : ""}`}>CSV</a>
                        ) : (
                          <button className="btn small log-action-btn" onClick={() => exportCsv(f.id)} disabled={busy}>Export CSV</button>
                        )}
                        {confirmDeleteId === f.id ? (
                          <>
                            <button className="btn small danger confirm log-action-btn" onClick={() => del(f.id)} disabled={busy}>Confirm delete</button>
                            <button className="btn small subtle log-action-btn" onClick={() => setConfirmDeleteId(null)} disabled={busy}>Cancel</button>
                          </>
                        ) : (
                          <button className="btn small danger log-action-btn" onClick={() => del(f.id)} disabled={busy}>Delete</button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
