import { PlotlyChart } from "./PlotlyChart.jsx";

export function LineChart({ data, color = "#5aa9e6", height = 120, unit = "", yMin, yMax }) {
  // callers pass a time window of history; PlotlyChart thins it for drawing
  const series = data ?? [];
  return (
    <div className="linechart">
      <PlotlyChart
        series={[{ id: "value", label: "value", data: series, color }]}
        unit={unit}
        yMin={yMin}
        yMax={yMax}
        height={height}
      />
    </div>
  );
}
