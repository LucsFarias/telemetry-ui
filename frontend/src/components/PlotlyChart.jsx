import { useEffect, useMemo, useRef } from "react";
import Plotly from "plotly.js-basic-dist-min";

const PLOT_BG = "rgba(0,0,0,0)";
const GRID = "rgba(124, 129, 148, 0.22)";
const TEXT = "#d7dae3";
const MUTED = "#7c8194";

// History is full-rate now (100 Hz feedback → ~3000 points in 30 s). Plotly
// stays smooth when each series is thinned to about this many points.
const MAX_POINTS = 600;

// Each chart redraws at most this often. The SSE pushes at 10 Hz and the robot
// page has ~17 charts: one Plotly.react per chart per frame kept the page at
// 100 % CPU (~7 fps) and the stream looked frozen. The newest data always wins.
const REDRAW_MS = 250;
const PLOT_CONFIG = { displayModeBar: false, responsive: true, scrollZoom: false };

/**
 * Min/max decimation: each bucket keeps its lowest and highest point (in x
 * order), so spikes and steps survive the thinning, unlike every-nth sampling.
 */
function decimate(x, y, maxPoints) {
  if (y.length <= maxPoints) return { x, y };
  const buckets = Math.max(1, Math.floor(maxPoints / 2));
  const size = y.length / buckets;
  const ox = [];
  const oy = [];
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor(b * size);
    const end = Math.min(y.length, Math.floor((b + 1) * size));
    if (end <= start) continue;
    let lo = start;
    let hi = start;
    for (let i = start + 1; i < end; i++) {
      if (y[i] < y[lo]) lo = i;
      if (y[i] > y[hi]) hi = i;
    }
    const [a, c] = lo <= hi ? [lo, hi] : [hi, lo];
    ox.push(x[a]); oy.push(y[a]);
    if (c !== a) { ox.push(x[c]); oy.push(y[c]); }
  }
  return { x: ox, y: oy };
}

function finiteSeries(series, maxPoints) {
  return (series ?? [])
    .map((s) => {
      const raw = s.data ?? [];
      const rawX = s.x ?? raw.map((_, i) => i);
      const x = [];
      const y = [];
      for (let i = 0; i < raw.length; i++) {
        if (Number.isFinite(raw[i]) && Number.isFinite(rawX[i])) { x.push(rawX[i]); y.push(raw[i]); }
      }
      const d = decimate(x, y, maxPoints);
      return { ...s, x: d.x, data: d.y };
    })
    .filter((s) => s.data.length >= 2);
}

function paddedRange(series, yMin, yMax) {
  let min = Number.isFinite(yMin) ? yMin : Math.min(...series.flatMap((s) => s.data));
  let max = Number.isFinite(yMax) ? yMax : Math.max(...series.flatMap((s) => s.data));
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const pad = (max - min) * 0.1;
  return [min - pad, max + pad];
}

export function PlotlyChart({
  series,
  unit = "",
  yMin,
  yMax,
  height = 120,
  showLegend = false,
  showSeriesInHover = false,
  compact = false,
  maxPoints = MAX_POINTS,
}) {
  const ref = useRef(null);
  const lastPlotElRef = useRef(null);
  const hasPlotRef = useRef(false);
  const lastDrawRef = useRef(0);
  const timerRef = useRef(0);
  const nextRef = useRef(null); // newest { el, data, layout } not drawn yet
  const visible = useMemo(() => finiteSeries(series, maxPoints), [series, maxPoints]);

  useEffect(() => {
    const el = ref.current;
    if (!visible.length) {
      nextRef.current = null;
      if (hasPlotRef.current && lastPlotElRef.current) {
        Plotly.purge(lastPlotElRef.current);
        hasPlotRef.current = false;
      }
      return;
    }
    if (!el) return;
    lastPlotElRef.current = el;

    const data = visible.map((s) => {
      const hoverLabel = s.hoverLabel ?? s.label ?? `#${s.id}`;
      return {
        type: "scatter",
        mode: "lines",
        name: s.label ?? `#${s.id}`,
        x: s.x,
        y: s.data,
        text: s.data.map(() => hoverLabel),
        line: { color: s.color ?? "#5aa9e6", width: compact ? 1.4 : 1.8 },
        hovertemplate: showSeriesInHover
          ? `%{text} - %{y:.3f}${unit ? ` ${unit}` : ""}<extra></extra>`
          : `%{y:.3f}${unit ? ` ${unit}` : ""}<extra></extra>`,
      };
    });

    const layout = {
      autosize: true,
      height,
      margin: compact ? { l: 2, r: 2, t: 2, b: 2 } : { l: 22, r: 8, t: 6, b: 16 },
      paper_bgcolor: PLOT_BG,
      plot_bgcolor: PLOT_BG,
      font: { color: TEXT, family: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", size: 10 },
      hovermode: "closest",
      showlegend: showLegend,
      legend: { orientation: "h", x: 0, y: 1.14, font: { color: TEXT, size: 10 } },
      xaxis: {
        visible: !compact,
        showgrid: false,
        zeroline: false,
        color: MUTED,
        fixedrange: true,
      },
      yaxis: {
        visible: !compact,
        range: paddedRange(visible, yMin, yMax),
        showgrid: true,
        gridcolor: GRID,
        zeroline: true,
        zerolinecolor: GRID,
        color: MUTED,
        fixedrange: true,
      },
    };

    nextRef.current = { el, data, layout };
    if (timerRef.current) return; // a redraw is already scheduled: it takes the newest
    const draw = () => {
      timerRef.current = 0;
      const next = nextRef.current;
      nextRef.current = null;
      if (!next || !next.el.isConnected) return;
      lastDrawRef.current = performance.now();
      Plotly.react(next.el, next.data, next.layout, PLOT_CONFIG);
      hasPlotRef.current = true;
    };
    const wait = REDRAW_MS - (performance.now() - lastDrawRef.current);
    if (wait <= 0) draw(); // first draw (and any after a quiet spell) is immediate
    else timerRef.current = setTimeout(draw, wait);
  }, [compact, height, showLegend, showSeriesInHover, unit, visible, yMax, yMin]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = 0;
      nextRef.current = null;
      if (hasPlotRef.current && lastPlotElRef.current) {
        Plotly.purge(lastPlotElRef.current);
        hasPlotRef.current = false;
      }
    };
  }, []);

  if (!visible.length) {
    if (compact) return <div className="plotly-chart compact empty" style={{ minHeight: height }} />;
    return <div className="linechart empty"><span className="offline-status muted"><span className="dot off" />NO DATA</span></div>;
  }

  return <div ref={ref} className={`plotly-chart ${compact ? "compact" : ""}`} style={{ minHeight: height }} />;
}
