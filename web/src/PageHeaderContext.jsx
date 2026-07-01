/**
 * PageHeaderContext.jsx
 * Small registry that lets each routed page contribute its heading (title,
 * subtitle, extra right-side node) to the app-wide TopBar without prop-drilling
 * through AppShell. Pages call usePageHeader({title, subtitle, right}) once in
 * their render; on unmount the header falls back to a default.
 *
 * Why not react-portals? A simple context avoids extra DOM plumbing and works
 * cleanly with route transitions (the effect that sets the header is torn down
 * on unmount).
 */

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";

const HeaderCtx = createContext(null);

export function PageHeaderProvider({ children }) {
  const [header, setHeader] = useState({ title: "", subtitle: null, right: null });
  const value = useMemo(() => ({ header, setHeader }), [header]);
  return <HeaderCtx.Provider value={value}>{children}</HeaderCtx.Provider>;
}

export function useHeaderState() {
  const ctx = useContext(HeaderCtx);
  if (!ctx) throw new Error("useHeaderState must be used within <PageHeaderProvider>");
  return ctx.header;
}

/**
 * Register this page's header. Accepts a values object; re-runs whenever any
 * value changes. Uses a ref to compare structurally so passing an inline object
 * every render doesn't churn the header state.
 */
export function usePageHeader({ title, subtitle, right } = {}) {
  const ctx = useContext(HeaderCtx);
  if (!ctx) throw new Error("usePageHeader must be used within <PageHeaderProvider>");
  const last = useRef(null);
  useEffect(() => {
    const next = { title: title ?? "", subtitle: subtitle ?? null, right: right ?? null };
    const cur = last.current;
    const same =
      cur &&
      cur.title === next.title &&
      cur.subtitle === next.subtitle &&
      cur.right === next.right;
    if (!same) {
      last.current = next;
      ctx.setHeader(next);
    }
  }, [title, subtitle, right, ctx]);
}
