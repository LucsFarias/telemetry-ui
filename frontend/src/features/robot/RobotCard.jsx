/**
 * RobotCard.jsx
 * One robot's panel: battery + kick bars, IR ball, vx/vy/w, motor velocity and
 * current (|x|) bars, and active alerts. memo'd so a card only re-renders when its own
 * data changes. `data` undefined => the slot has never reported (placeholder).
 */

import { memo } from "react";
import { Bar, SignedBar } from "../../components/Bar.jsx";
import { RobotPattern } from "../field/RobotPattern.jsx";
import { batteryColor, capacityColor, speedColor } from "../../lib/colors.js";

const s1 = (n) => `${n >= 0 ? "+" : ""}${n.toFixed(1)}`;

function MotorColumn({ title, values, max, unit, digits, colorFn, signed = true, disabled = false }) {
  const BarComp = signed ? SignedBar : Bar;
  return (
    <div className={`motor-col ${disabled ? "disabled" : ""}`}>
      <div className="section">{title}</div>
      {values.map((v, i) => (
        <BarComp
          key={i}
          label={`M${i + 1}`}
          value={v}
          max={max}
          unit={unit}
          digits={digits}
          color={colorFn(v)}
          disabled={disabled}
        />
      ))}
    </div>
  );
}

function RobotCard({ id, data, thresholds: t, scales: sc, name }) {
  const offline = !data || !data.online;
  const empty = !data;
  const cls = `card ${empty ? "empty" : offline ? "offline" : data.alerts.length ? "alert" : "ok"}`;
  const badge = empty
    ? "—"
    : offline
      ? "OFFLINE"
      : data.alerts.length
        ? `⚠️ ${data.alerts.length}`
        : "✓ OK";

  const overVx = data && Math.abs(data.vx) > sc.bodySpeedMax ? "over" : "";
  const overVy = data && Math.abs(data.vy) > sc.bodySpeedMax ? "over" : "";

  return (
    <div className={cls}>
      <div className="card-head">
        <RobotPattern id={id} size={29} />
        <span className="rid" title={name ? `#${id} - ${name}` : `#${id}`}>
          #{id}
          {name ? ` - ${name}` : ""}
        </span>
        <span className="badge">{badge}</span>
      </div>

      {empty ? (
        <div className="empty-note"><span className="offline-status muted"><span className="dot off" />NO DATA</span></div>
      ) : (
        <>
          <Bar
            label={data.battery <= t.batteryWarn ? "🪫" : "🔋"}
            value={data.battery}
            min={sc.batteryEmpty}
            max={sc.batteryFull}
            unit="V"
            digits={2}
            color={batteryColor(data.battery, t)}
          />
          <Bar
            label={<span className="bolt">⚡</span>}
            value={data.kickLoad}
            max={t.capacitorOver ?? 85} // full bar = firmware cut-off (+margin); ~75 % is "charged"
            unit="%"
            digits={0}
            color={capacityColor(data.kickLoad, t)}
          />

          <div className="meta-row">
            <span className="ir">
              IR <span className={`ir-light ${data.irBall ? "on" : "off"}`}>💡</span>
            </span>
            <span className="kine">
              <em>vx</em> <b className={overVx}>{s1(data.vx)}</b>
              <em>vy</em> <b className={overVy}>{s1(data.vy)}</b>
              <i>m/s</i> <em>w</em> {s1(data.w)} <i>rad/s</i>
            </span>
          </div>

          <div className="motors">
            <MotorColumn
              title="Speed (rad/s)"
              values={data.speed}
              max={sc.motorSpeedMax}
              unit=""
              digits={0}
              colorFn={speedColor}
            />
            <MotorColumn
              title="Current raw (A)"
              values={data.current}
              max={sc.currentMax}
              unit=""
              digits={1}
              colorFn={() => "#9ca3af"}
              signed={false}
            />
          </div>

          <ul className="alerts">
            {data.alerts.map((a, i) => (
              <li key={i} className={a.level}>
                ⚠️ {a.message}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export default memo(RobotCard);
