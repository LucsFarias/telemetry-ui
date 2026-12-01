/**
 * api.js
 * One fetch helper for the whole UI. When the backend runs with
 * TELEMETRY_TOKEN (team password), every request that changes state needs the
 * X-Telemetry-Token header; reading telemetry does not. The password typed in
 * the top bar is kept in localStorage so each device unlocks once.
 */

import { useEffect, useSyncExternalStore } from "react";

const STORAGE_KEY = "telemetry-ui.token";

function readStored() {
  try { return localStorage.getItem(STORAGE_KEY) ?? ""; } catch { return ""; }
}

// required: backend asks for a password; ok: our token is accepted
let state = { token: readStored(), required: false, ok: true, checked: false };
const listeners = new Set();

function setState(patch) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** fetch() that adds the team password; a 401 marks this device as locked. */
export async function apiFetch(url, init = {}) {
  const headers = new Headers(init.headers ?? undefined);
  if (state.token) headers.set("X-Telemetry-Token", state.token);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) setState({ required: true, ok: false });
  return res;
}

/** Ask the backend whether a password is needed and whether ours is valid. */
export async function checkAuth() {
  try {
    const r = await apiFetch("/api/auth");
    if (!r.ok) return state;
    const { required, ok } = await r.json();
    setState({ required: !!required, ok: !!ok, checked: true });
  } catch {
    /* backend unreachable: keep the last known state */
  }
  return state;
}

/** Save a password and test it. Resolves true when the backend accepts it. */
export async function unlock(token) {
  const t = String(token ?? "").trim();
  try { localStorage.setItem(STORAGE_KEY, t); } catch { /* per-tab only */ }
  setState({ token: t });
  const s = await checkAuth();
  return s.ok;
}

export function lock() {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  setState({ token: "" });
  void checkAuth();
}

/**
 * { required, ok, checked } — `canAct` is false only when the backend needs a
 * password and this device does not have a valid one.
 */
export function useAuth() {
  const s = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (!state.checked) void checkAuth();
  }, []);
  return { ...s, canAct: !s.required || s.ok };
}
