/**
 * auth.ts
 * Optional team password for actions. When TELEMETRY_TOKEN is set, every
 * request that changes state (anything but GET/HEAD/OPTIONS on /api/*) must
 * carry the same value in the X-Telemetry-Token header. Watching telemetry
 * (/stream, /api/state, log list, downloads) stays open to anyone who can
 * reach the page. Without TELEMETRY_TOKEN nothing is checked (local dev).
 */

import crypto from "node:crypto";
import type http from "node:http";

export const TOKEN_HEADER = "x-telemetry-token";

const configuredToken = process.env.TELEMETRY_TOKEN?.trim() ?? "";

export const AUTH_REQUIRED = configuredToken.length > 0;

const expected = crypto.createHash("sha256").update(configuredToken).digest();

/** True when the request carries the configured token (or none is configured). */
export function hasValidToken(req: http.IncomingMessage): boolean {
  if (!AUTH_REQUIRED) return true;
  const raw = req.headers[TOKEN_HEADER];
  const given = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (!given) return false;
  // Hash both sides so the comparison is constant-time regardless of length.
  const digest = crypto.createHash("sha256").update(given).digest();
  return crypto.timingSafeEqual(digest, expected);
}

/** Methods that only read state never need the token. */
export function needsToken(method: string | undefined, url: string): boolean {
  if (!AUTH_REQUIRED) return false;
  if (!url.startsWith("/api/")) return false;
  if (url === "/api/auth") return false;
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}
