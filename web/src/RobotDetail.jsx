/**
 * RobotDetail.jsx
 * Per-robot detail view. Phase 1: header + enlarged pattern + status only.
 * Phases 3–4 add the stat tiles and per-motor charts.
 */

import { useParams } from "react-router-dom";
import { useTelemetry } from "./TelemetryProvider.jsx";
import { RobotPattern } from "./RobotPattern.jsx";
import { robotStatus } from "./status.js";

const STATUS_LABEL = {
  empty: "no data",
  offline: "offline",
  ok: "online",
  warn: "warning",
  critical: "critical",
};

export default function RobotDetail() {
  const { id } = useParams();
  const rid = Number(id);
  const { robots } = useTelemetry();
  const data = robots[rid];
  const st = robotStatus(data);

  return (
    <div className="detail">
      <header className="detail-head">
        <RobotPattern id={rid} size={40} />
        <h1>Robot {rid}</h1>
        <span className={`detail-status ${st}`}>{STATUS_LABEL[st]}</span>
      </header>

      <p className="placeholder">
        Detail view — stats &amp; per-motor charts coming next (Phases 3–4).
      </p>
    </div>
  );
}
