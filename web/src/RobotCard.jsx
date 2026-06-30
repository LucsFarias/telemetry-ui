/**
 * RobotCard.jsx
 * One robot's panel: battery + kick bars, IR ball, vx/vy/w, motor velocity and
 * current bars, and active alerts. memo'd so a card only re-renders when its own
 * data changes. `data` undefined => the slot has never reported (placeholder).
 */

import { memo } from "react";
import { Bar, SignedBar } from "./Bar.jsx";
import { RobotPattern } from "./RobotPattern.jsx";
import { batteryColor, magnitudeColor, kickColor } from "./colors.js";

const s1 = (n) => `${n >= 0 ? "+" : ""}${n.toFixed(1)}`;

function MotorColumn({ title, values, max, warn, crit }) {
  return (
    <div className="motor-col">
      <div className="section">{title}</div>
      {values.map((v, i) => (
        <SignedBar
          key={i}
          label={`M${i + 1}`}
          value={v}
          max={max}
          color={magnitudeColor(v, warn, crit)}
        />
      ))}
    </div>
  );
}

function RobotCard({ id, data, thresholds: t }) {
  const offline = !data || !data.online;
  const empty = !data;
  const cls = `card ${empty ? "empty" : offline ? "offline" : data.alerts.length ? "alert" : "ok"}`;
  const badge = empty
    ? "—"
    : offline
      ? "OFFLINE"
      : data.alerts.length
        ? `⚠ ${data.alerts.length}`
        : "✓ OK";

  // generous scales so normal motion sits mid-bar and criticals peg the ends
  const velMax = t.velocityCritical * 1.4;
  const curMax = t.currentCritical * 1.5;

  return (
    <div className={cls}>
      <div className="card-head">
        <RobotPattern id={id} size={29} />
        <span className="rid">#{id}</span>
        <span className="badge">{badge}</span>
      </div>

      {empty ? (
        <div className="empty-note">no data</div>
      ) : (
        <>
          <Bar
            label={data.battery <= t.batteryWarn ? "🪫" : "🔋"}
            value={data.battery}
            max={12.6}
            unit="V"
            color={batteryColor(data.battery, t)}
          />
          <Bar
            label={<span className={`bolt ${data.kickLoad > 40 ? "hot" : ""}`}>⚡</span>}
            value={data.kickLoad}
            max={100}
            unit="%"
            color={kickColor(data.kickLoad, t)}
          />

          <div className="meta-row">
            <span className="ir">
              IR <span className={`ir-light ${data.irBall ? "on" : "off"}`}>💡</span>
            </span>
            <span className="kine">
              <em>vx</em> {s1(data.vx)} <em>vy</em> {s1(data.vy)} <em>w</em> {s1(data.w)}
            </span>
          </div>

          <div className="motors">
            <MotorColumn
              title="Vel"
              values={data.velocity}
              max={velMax}
              warn={t.velocityWarn}
              crit={t.velocityCritical}
            />
            <MotorColumn
              title="Cur"
              values={data.current}
              max={curMax}
              warn={t.currentWarn}
              crit={t.currentCritical}
            />
          </div>

          <ul className="alerts">
            {data.alerts.map((a, i) => (
              <li key={i} className={a.level}>
                {a.level === "critical" ? "🔴" : "🟡"} {a.message}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export default memo(RobotCard);
