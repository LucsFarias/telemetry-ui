import { PlotlyChart } from "./PlotlyChart.jsx";

export function LineChart({ data, color = "#5aa9e6", height = 120, unit = "", yMin, yMax }) {
  const series = (data ?? []).slice(-200);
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
