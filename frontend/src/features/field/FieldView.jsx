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

import { useLayoutEffect, useRef, useState } from "react";
import { DEFAULT_SCALES, DEFAULT_THRESHOLDS } from "../../lib/defaults.js";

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
const OURS = "#33c46a"; // green border for our (RoboCIn) robots
// Small dot on the robot's top-right while its command has the dribbler on.
// It shows the command in effect, not the motor: the feedback has no dribbler state.
const DRIBBLER_COLOR = "#f97316";
const DRIBBLER_R = 28; // mm
// Centre offset along x and y from the robot centre: clear of the green "ours" ring.
const DRIBBLER_OFFSET = ROBOT_R * 1.3; // mm
// On the highlighted robot the dots move out past the cyan ring (outer edge ~158 mm).
const DRIBBLER_OFFSET_HIGHLIGHT = ROBOT_R * 1.6; // mm
// Same dot on the top-left while the command has Speed.robotLockedToMove set.
const LOCKED_COLOR = "#a855f7";

// Motion arrows from SSL-Vision (field.ts estimates vx/vy and ax/ay per robot).
const VEL_COLOR = "#f8fafc";
const ACC_COLOR = "#ff9f43";
const VEL_BASE_MM = 140;        // minimum visible length (slow test runs, ~0.1 m/s)
const VEL_MM_PER_MPS = 420;     // + this per m/s
const VEL_MAX_MM = 1100;
const VEL_MIN_MPS = 0.06;       // below this the robot is "stopped" (vision noise)
const ACC_BASE_MM = 100;
const ACC_MM_PER_MPS2 = 200;    // + this per m/s²
const ACC_MAX_MM = 800;
const ACC_MIN_MPS2 = 0.4;

/**
 * Arrow starting just outside the robot disc, pointing along (dx, dy) in field
 * coordinates (y up), `len` mm long, drawn as a dark halo + coloured stroke so
 * it reads on grass and over other robots.
 */
function MotionArrow({ cx, cy, dx, dy, len, color, width, head }) {
  const n = Math.hypot(dx, dy);
  if (!n || len <= 0) return null;
  const ux = dx / n;
  const uy = -dy / n; // svg y is flipped
  const sx = cx + ux * (ROBOT_R + 20);
  const sy = cy + uy * (ROBOT_R + 20);
  const tx = sx + ux * len;
  const ty = sy + uy * len;
  const bx = tx - ux * head; // base of the head
  const by = ty - uy * head;
  const px = -uy * head * 0.55;
  const py = ux * head * 0.55;
  const tri = `${tx},${ty} ${bx + px},${by + py} ${bx - px},${by - py}`;
  return (
    <g pointerEvents="none">
      <line x1={sx} y1={sy} x2={bx} y2={by} stroke="#020617" strokeWidth={width + 14} strokeLinecap="round" opacity={0.7} />
      <polygon points={tri} fill="#020617" stroke="#020617" strokeWidth={14} strokeLinejoin="round" opacity={0.7} />
      <line x1={sx} y1={sy} x2={bx} y2={by} stroke={color} strokeWidth={width} strokeLinecap="round" />
      <polygon points={tri} fill={color} />
    </g>
  );
}

const s1 = (n) => (n == null || !Number.isFinite(n) ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(1)}`);
const visionMotion = (r) => `${(Math.hypot(r.vx ?? 0, r.vy ?? 0) / 1000).toFixed(2)} m/s · ${(Math.hypot(r.ax ?? 0, r.ay ?? 0) / 1000).toFixed(1)} m/s²`;
const currentText = (current) => current ? current.map((v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}`).join(" / ") : "—";
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

function hexToRgb(hex) {
  const s = hex.replace("#", "");
  return {
    r: parseInt(s.slice(0, 2), 16),
    g: parseInt(s.slice(2, 4), 16),
    b: parseInt(s.slice(4, 6), 16),
  };
}

function mixHex(a, b, t) {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const m = clamp(t, 0, 1);
  const ch = (x, y) => Math.round(x + (y - x) * m).toString(16).padStart(2, "0");
  return `#${ch(ca.r, cb.r)}${ch(ca.g, cb.g)}${ch(ca.b, cb.b)}`;
}

function batteryOverlay(team, battery, scales) {
  const empty = scales.batteryEmpty ?? DEFAULT_SCALES.batteryEmpty;
  const full = scales.batteryFull ?? DEFAULT_SCALES.batteryFull;
  const pct = clamp((battery - empty) / Math.max(0.01, full - empty), 0, 1);
  const base = TEAM_FILL[team] ?? TEAM_FILL.blue;
  const radius = ROBOT_R * 0.8 * (1 - pct);
  let fill;
  if (team === "yellow") {
    // Yellow becomes orange first, then red only near empty so it remains
    // distinguishable from blue robots for most of the discharge curve.
    fill = pct > 0.35
      ? mixHex("#f97316", base, (pct - 0.35) / 0.65)
      : mixHex("#ef4444", "#f97316", pct / 0.35);
  } else {
    fill = mixHex("#ef4444", base, pct);
  }
  return { fill, radius };
}

function RobotTooltip({ hover, ours, data, name, thresholds, canOpen }) {
  const { r, px, py, cw, ch } = hover;
  const tipRef = useRef(null);
  const [pos, setPos] = useState({ left: px, top: py, ready: false });
  const label = name ? `#${r.id} · ${name}` : `#${r.id}`;
  const online = !!data?.online;
  const speedMag = data ? Math.hypot(data.vx ?? 0, data.vy ?? 0) : null;

  // Clamp the tooltip so it always fits inside the field panel: place it to the
  // right of the cursor, flip to the left when it would overflow the right edge,
  // and keep it within the top/bottom bounds.
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const M = 8;
    let left = px + 14;
    if (left + w > cw - M) left = px - 14 - w; // flip to the left of the cursor
    left = Math.max(M, Math.min(left, cw - w - M));
    let top = py - h / 2;
    top = Math.max(M, Math.min(top, ch - h - M));
    setPos({ left, top, ready: true });
  }, [px, py, cw, ch, ours, data, name]);

  return (
    <div
      ref={tipRef}
      className="field-tip"
      style={{ left: pos.left, top: pos.top, visibility: pos.ready ? "visible" : "hidden" }}
    >
      <div className={`field-tip-head ${r.team}`}>
        <span className="field-tip-swatch" />
        <span className="field-tip-title">{label}</span>
        {ours ? <span className={`field-tip-dot ${online ? "on" : "off"}`} /> : null}
      </div>

      {ours && data ? (
        <dl className="field-tip-stats">
          <div><dt>{data.battery <= thresholds.batteryWarn ? "🪫" : "🔋"} Battery</dt><dd>{data.battery?.toFixed(2) ?? "—"} V</dd></div>
          <div><dt>⚡ Capacitor</dt><dd>{data.kickLoad?.toFixed(0) ?? "—"} %</dd></div>
          <div><dt>💡 IR ball</dt><dd>{data.irBall ? "yes" : "no"}</dd></div>
          <div><dt>🏃 Speed |v|</dt><dd>{speedMag != null ? speedMag.toFixed(2) : "—"} m/s</dd></div>
          <div><dt>↔️ vx / vy</dt><dd>{s1(data.vx)} / {s1(data.vy)} m/s</dd></div>
          <div><dt>↻ ω</dt><dd>{s1(data.w)} rad/s</dd></div>
          <div><dt>👁 Vision |v| / |a|</dt><dd>{visionMotion(r)}</dd></div>
          <div><dt>🔌 Current</dt><dd>{currentText(data.current)} A</dd></div>
          {data.alerts?.length ? (
            <div><dt>⚠️ Alerts</dt><dd className="field-tip-alert">{data.alerts.length}</dd></div>
          ) : null}
        </dl>
      ) : ours ? (
        <div className="field-tip-empty">no telemetry</div>
      ) : (
        <dl className="field-tip-stats">
          <div><dt>🏳️ Team</dt><dd>{r.team}</dd></div>
          <div><dt>📍 Position</dt><dd>{Math.round(r.x)}, {Math.round(r.y)} mm</dd></div>
          <div><dt>👁 |v| / |a|</dt><dd>{visionMotion(r)}</dd></div>
        </dl>
      )}
      {canOpen ? <div className="field-tip-action">click to open robot page</div> : null}
    </div>
  );
}

export function FieldView({ field, team = "blue", highlightId, ourTeam, robotData, names, thresholds = DEFAULT_THRESHOLDS, scales = DEFAULT_SCALES, onRobotClick }) {
  const wrapRef = useRef(null);
  const [hover, setHover] = useState(null); // { r, px, py }

  const setHoverAt = (r, e) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect) return;
    setHover({ r, px: e.clientX - rect.left, py: e.clientY - rect.top, cw: rect.width, ch: rect.height });
  };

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
    <div className="field-view" ref={wrapRef}>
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
          const ours = ourTeam != null && r.team === ourTeam;
          const cx = r.x;
          const cy = Y(r.y);
          const hx = cx + Math.cos(r.orientation) * ROBOT_R * 1.15;
          const hy = cy - Math.sin(r.orientation) * ROBOT_R * 1.15;
          const speedMps = Math.hypot(r.vx ?? 0, r.vy ?? 0) / 1000;
          const accMps2 = Math.hypot(r.ax ?? 0, r.ay ?? 0) / 1000;
          const telemetry = ours ? robotData?.[r.id] : null;
          const battery = telemetry ? batteryOverlay(r.team, telemetry.battery, scales) : null;
          const canOpen = ours && typeof onRobotClick === "function";
          // command in effect (unification, this UI or replay) asks for the dribbler
          const dribbling = !!telemetry?.command?.dribbler;
          const lockedToMove = !!telemetry?.command?.robotLockedToMove;
          const dotOffset = mine ? DRIBBLER_OFFSET_HIGHLIGHT : DRIBBLER_OFFSET;
          return (
            <g
              key={`${r.team}-${r.id}`}
              opacity={highlightId != null && !mine ? 0.75 : 1}
              style={{ cursor: canOpen ? "pointer" : "default" }}
              onMouseEnter={(e) => setHoverAt(r, e)}
              onMouseMove={(e) => setHoverAt(r, e)}
              onMouseLeave={() => setHover(null)}
              onClick={(e) => {
                if (!canOpen) return;
                e.stopPropagation();
                onRobotClick(r.id, r);
              }}
            >
              {mine ? <circle cx={cx} cy={cy} r={ROBOT_R + 55} fill="none" stroke={HIGHLIGHT} strokeWidth={26} /> : null}
              {ours ? <circle cx={cx} cy={cy} r={ROBOT_R + 30} fill="none" stroke={OURS} strokeWidth={22} /> : null}
              {ours ? <circle cx={cx} cy={cy} r={ROBOT_R + 8} fill="none" stroke="#0b0f14" strokeWidth={10} /> : null}
              <circle
                cx={cx}
                cy={cy}
                r={ROBOT_R}
                fill={TEAM_FILL[r.team]}
                stroke={ours ? TEAM_FILL[r.team] : "#0b0f14"}
                strokeWidth={ours ? 16 : 10}
              />
              {battery && battery.radius > 0.5 ? (
                <circle
                  cx={cx}
                  cy={cy}
                  r={battery.radius}
                  fill={battery.fill}
                  stroke="#0b0f14"
                  strokeWidth={8}
                  opacity={0.92}
                />
              ) : null}
              <line x1={cx} y1={cy} x2={hx} y2={hy} stroke="#0b0f14" strokeWidth={22} strokeLinecap="round" />
              {dribbling ? (
                <circle
                  cx={cx + dotOffset}
                  cy={cy - dotOffset}
                  r={DRIBBLER_R}
                  fill={DRIBBLER_COLOR}
                  stroke="#0b0f14"
                  strokeWidth={10}
                >
                  <title>dribbler on (commanded)</title>
                </circle>
              ) : null}
              {lockedToMove ? (
                <circle
                  cx={cx - dotOffset}
                  cy={cy - dotOffset}
                  r={DRIBBLER_R}
                  fill={LOCKED_COLOR}
                  stroke="#0b0f14"
                  strokeWidth={10}
                >
                  <title>locked to move (commanded)</title>
                </circle>
              ) : null}
              {accMps2 >= ACC_MIN_MPS2 ? (
                <MotionArrow cx={cx} cy={cy} dx={r.ax} dy={r.ay} len={clamp(ACC_BASE_MM + accMps2 * ACC_MM_PER_MPS2, 0, ACC_MAX_MM)} color={ACC_COLOR} width={18} head={70} />
              ) : null}
              {speedMps >= VEL_MIN_MPS ? (
                <MotionArrow cx={cx} cy={cy} dx={r.vx} dy={r.vy} len={clamp(VEL_BASE_MM + speedMps * VEL_MM_PER_MPS, 0, VEL_MAX_MM)} color={VEL_COLOR} width={26} head={95} />
              ) : null}
              <text
                x={cx}
                y={cy - ROBOT_R * 1.45}
                textAnchor="middle"
                fontSize={ROBOT_R * 0.95}
                fontWeight="900"
                fill="#f8fafc"
                stroke="#020617"
                strokeWidth={18}
                paintOrder="stroke fill"
              >
                {r.id}
              </text>
              {/* invisible hit target so the whole disc (and ring) is hoverable */}
              <circle cx={cx} cy={cy} r={ROBOT_R + 40} fill="transparent" />
            </g>
          );
        })}
      </svg>

      {hover ? (
        <RobotTooltip
          hover={hover}
          ours={ourTeam != null && hover.r.team === ourTeam}
          data={ourTeam != null && hover.r.team === ourTeam ? robotData?.[hover.r.id] : null}
          name={ourTeam != null && hover.r.team === ourTeam ? names?.[hover.r.id] : undefined}
          thresholds={thresholds}
          canOpen={ourTeam != null && hover.r.team === ourTeam && typeof onRobotClick === "function"}
        />
      ) : null}

      {!online ? <div className="field-overlay"><span className="offline-status"><span className="dot off" />NO VISION</span></div> : null}
    </div>
  );
}
