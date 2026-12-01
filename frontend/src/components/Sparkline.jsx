import { PlotlyChart } from "./PlotlyChart.jsx";

export function Sparkline({ data, color = "#5aa9e6", height = 20, step = false, min, max }) {
  const series = data ?? [];
  const plotSeries = step
    ? series.flatMap((v, i) => (i === 0 ? [v] : [series[i - 1], v]))
    : series;

  return (
    <div className="spark">
      <PlotlyChart
        series={[{ id: "value", label: "value", data: plotSeries, color }]}
        yMin={min}
        yMax={max}
        height={height}
        compact
        maxPoints={160}
      />
    </div>
  );
}
