/**
 * FieldView.jsx
 * Top-down SVG render of the SSL field from live SSL-Vision data: field
 * markings (from geometry), every detected robot (blue & yellow), and the ball.
 * The robot being viewed on this page (our team + matching id) is highlighted.
 *
 * Coordinates are SSL-Vision millimetres: origin at field centre, +x toward the
 * right goal, +y up. SVG's y grows downward, so field y is negated when drawing
 * (kept as a helper rather than a group flip so robot-id labels stay upright).
 */

const DEFAULT_GEOMETRY = {
  fieldLength: 9000,
  fieldWidth: 6000,
  goalWidth: 1000,
  goalDepth: 180,
  boundaryWidth: 300,
  penaltyAreaDepth: 1000,
  penaltyAreaWidth: 2000,
  centerCircleRadius: 500,
  lineThickness: 10,
  ballRadius: 21.5,
};

const LINE = "#c9d4e3";
const LINE_W = 20; // mm — thicker than real lines so they read when zoomed out
const ROBOT_R = 90; // mm
const TEAM_FILL = { blue: "#3b82f6", yellow: "#eab308" };
const HIGHLIGHT = "#22d3ee";

export function FieldView({ field, team = "blue", highlightId }) {
  const geo = field?.geometry ?? DEFAULT_GEOMETRY;
  const L = geo.fieldLength;
  const W = geo.fieldWidth;
  // Use a display-only boundary that's tighter than the real SSL boundary
  // (typically 300 mm — visually a big letterbox at zoomed-out sizes). The
  // goal boxes still stick out past the goal line, so keep enough padding for
  // them plus a small hairline.
  const displayBnd = Math.max(geo.goalDepth + 30, 80);
  const totalW = L + 2 * displayBnd;
  const totalH = W + 2 * displayBnd;
  const viewBox = `${-totalW / 2} ${-totalH / 2} ${totalW} ${totalH}`;

  const penD = geo.penaltyAreaDepth;
  const penW = geo.penaltyAreaWidth;
  const robots = field?.robots ?? [];
  const ball = field?.ball ?? null;
  const online = !!field?.online;

  // field y -> svg y
  const Y = (y) => -y;

  const line = (x1, y1, x2, y2, key) => (
    <line key={key} x1={x1} y1={Y(y1)} x2={x2} y2={Y(y2)} stroke={LINE} strokeWidth={LINE_W} strokeLinecap="round" />
  );

  return (
    <div className="field-view">
      <svg viewBox={viewBox} preserveAspectRatio="xMidYMid meet" className="field-svg" role="img" aria-label="field view">
        {/* grass */}
        <rect x={-totalW / 2} y={-totalH / 2} width={totalW} height={totalH} fill="#0f2417" rx={12} />
        <rect x={-L / 2} y={-W / 2} width={L} height={W} fill="#123a22" />

        {/* outer boundary + halfway line + center circle */}
        <rect x={-L / 2} y={-W / 2} width={L} height={W} fill="none" stroke={LINE} strokeWidth={LINE_W} />
        {line(0, -W / 2, 0, W / 2, "half")}
        <circle cx={0} cy={0} r={geo.centerCircleRadius} fill="none" stroke={LINE} strokeWidth={LINE_W} />
        <circle cx={0} cy={0} r={LINE_W * 1.5} fill={LINE} />

        {/* penalty / defense areas */}
        <rect x={-L / 2} y={-penW / 2} width={penD} height={penW} fill="none" stroke={LINE} strokeWidth={LINE_W} />
        <rect x={L / 2 - penD} y={-penW / 2} width={penD} height={penW} fill="none" stroke={LINE} strokeWidth={LINE_W} />

        {/* goals */}
        <rect x={-L / 2 - geo.goalDepth} y={-geo.goalWidth / 2} width={geo.goalDepth} height={geo.goalWidth} fill="none" stroke={LINE} strokeWidth={LINE_W} />
        <rect x={L / 2} y={-geo.goalWidth / 2} width={geo.goalDepth} height={geo.goalWidth} fill="none" stroke={LINE} strokeWidth={LINE_W} />

        {/* ball */}
        {ball ? <circle cx={ball.x} cy={Y(ball.y)} r={Math.max(geo.ballRadius, 45)} fill="#ff7a1a" stroke="#7a2e00" strokeWidth={8} /> : null}

        {/* robots */}
        {robots.map((r) => {
          const mine = r.team === team && r.id === highlightId;
          const cx = r.x;
          const cy = Y(r.y);
          const hx = cx + Math.cos(r.orientation) * ROBOT_R * 1.15;
          const hy = cy - Math.sin(r.orientation) * ROBOT_R * 1.15;
          return (
            <g key={`${r.team}-${r.id}`} opacity={highlightId != null && !mine ? 0.75 : 1}>
              {mine ? <circle cx={cx} cy={cy} r={ROBOT_R + 55} fill="none" stroke={HIGHLIGHT} strokeWidth={26} /> : null}
              <circle cx={cx} cy={cy} r={ROBOT_R} fill={TEAM_FILL[r.team]} stroke="#0b0f14" strokeWidth={10} />
              <line x1={cx} y1={cy} x2={hx} y2={hy} stroke="#0b0f14" strokeWidth={22} strokeLinecap="round" />
              <text x={cx} y={cy} dy={ROBOT_R * 0.34} textAnchor="middle" fontSize={ROBOT_R * 1.0} fontWeight="700" fill="#0b0f14">
                {r.id}
              </text>
            </g>
          );
        })}
      </svg>

      {!online ? <div className="field-overlay">waiting for SSL-Vision…</div> : null}
    </div>
  );
}
