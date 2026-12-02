/**
 * monitor.ts
 * Entry point: wires receiver -> parser -> registry and prints a simple
 * console dashboard. This replicates the core of the Python monitor and is used
 * to validate that Node receives + decodes the protobuf telemetry correctly.
 */

/**
 * monitor.ts
 * Console dashboard entry point. Uses the shared Collector and prints a simple
 * text view — handy for validating the backend without a browser.
 */

import { MULTICAST_GROUP, RECEIVE_PORT } from "./config/constants";
import { Collector } from "./collector";
import type { RobotView } from "./core/registry";

function f(n: number, d = 2): string {
  return n.toFixed(d);
}

function renderRow(view: RobotView): string {
  const r = view.snapshot;
  const v = r.speed;
  const c = r.current;
  const status = view.online
    ? view.alerts.length
      ? `⚠ ${view.alerts.length}`
      : "OK"
    : "OFFLINE";
  const head =
    `#${String(r.robotId).padStart(2)} [${status.padEnd(7)}] ` +
    `bat=${f(r.battery)}V kick=${f(r.kickLoad, 0)}% ball=${r.irBall ? "●" : "○"} ` +
    `vxyw=(${f(r.vx)},${f(r.vy)},${f(r.w)}) ` +
    `spd=[${f(v.m1, 0)},${f(v.m2, 0)},${f(v.m3, 0)},${f(v.m4, 0)}] ` +
    `cur=[${f(c.m1)},${f(c.m2)},${f(c.m3)},${f(c.m4)}]`;
  const alertLines = view.alerts.map(
    (a) => `      ${a.level === "critical" ? "🔴" : "🟡"} ${a.message}`,
  );
  return [head, ...alertLines].join("\n");
}

async function main(): Promise<void> {
  const collector = new Collector();
  await collector.start();

  console.log(`Listening ${MULTICAST_GROUP}:${RECEIVE_PORT} (iface ${collector.interface})`);
  console.log("Ctrl+C to stop\n");

  const timer = setInterval(() => {
    if (process.stdout.isTTY) console.clear();
    const views = collector.view();
    const s = collector.summary();
    console.log(
      `Robot Telemetry (Node)  packets=${s.packets}  errors=${s.errors}  robots=${s.robots}  online=${s.online}`,
    );
    console.log("─".repeat(96));
    for (const v of views) console.log(renderRow(v));
    console.log("");
  }, 1000);

  process.on("SIGINT", () => {
    clearInterval(timer);
    collector.stop();
    console.log("\nStopped.");
    process.exit(0);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
