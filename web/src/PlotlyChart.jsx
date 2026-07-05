import { useEffect, useMemo, useRef } from "react";
import Plotly from "plotly.js-basic-dist-min";

const PLOT_BG = "rgba(0,0,0,0)";
const GRID = "rgba(124, 129, 148, 0.22)";
const TEXT = "#d7dae3";
const MUTED = "#7c8194";

function finiteSeries(series) {
  return (series ?? [])
    .map((s) => ({
      ...s,
      data: (s.data ?? []).filter((v) => Number.isFinite(v)),
    }))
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
}) {
  const ref = useRef(null);
  const lastPlotElRef = useRef(null);
  const hasPlotRef = useRef(false);
  const visible = useMemo(() => finiteSeries(series), [series]);

  useEffect(() => {
    const el = ref.current;
    if (!visible.length) {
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
        x: s.x ?? s.data.map((_, i) => i),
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

    Plotly.react(el, data, layout, {
      displayModeBar: false,
      responsive: true,
      scrollZoom: false,
    });
    hasPlotRef.current = true;
  }, [compact, height, showLegend, showSeriesInHover, unit, visible, yMax, yMin]);

  useEffect(() => {
    return () => {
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
