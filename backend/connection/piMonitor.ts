/**
 * piMonitor.ts
 * Answers "this robot is on, why isn't it in the UI?" without anyone having to
 * ssh in. Field case: a Raspberry was up on Wi-Fi and its main board was
 * sending feedback over the cable, but pythonForwarder.service was disabled,
 * so nothing was relayed. From the PC that looks exactly like "robot missing".
 *
 * For each Raspberry IP we combine two facts:
 *   - is it sending feedback?           (collector: feedback sources)
 *   - is the host up at all?            (TCP connect to ssh :22 — connected or
 *                                         refused = up, timeout = down)
 * and derive one state:
 *   sending -> fine
 *   silent  -> Pi is on but relays nothing (forwarder not running)
 *   down    -> Pi off, booting, or not on this Wi-Fi
 *
 * Known Pis (robot_table.json + anything that ever sent feedback) are checked
 * in the background while silent. A full sweep of the Raspberry range
 * (x.x.x.100-199, same convention as ssl-pi src/namingResolution.py) only runs
 * on demand (Rescan), to keep network chatter minimal.
 */

import net from "node:net";

const SSH_PORT = 22;
const PROBE_TIMEOUT_MS = 700;
const BACKGROUND_EVERY_MS = 10_000;
const SWEEP_FROM = 100;
const SWEEP_TO = 199;
const SWEEP_CONCURRENCY = 32;

export interface ProbeResult {
  up: boolean;
  ssh: boolean; // port 22 accepted: almost certainly one of our Raspberries
  rttMs: number | null;
  checkedAt: number; // Date.now()
}

/** connected = up + ssh, refused = up, timeout / unreachable = down */
export function probeHost(ip: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const sock = net.connect({ host: ip, port: SSH_PORT });
    let done = false;
    const finish = (up: boolean, ssh: boolean) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve({ up, ssh, rttMs: up ? Math.round(performance.now() - t0) : null, checkedAt: Date.now() });
    };
    sock.setTimeout(timeoutMs, () => finish(false, false));
    sock.once("connect", () => finish(true, true));
    sock.once("error", (err: NodeJS.ErrnoException) => finish(err.code === "ECONNREFUSED", false));
  });
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
}

export interface PiMonitorDeps {
  /** IPs that should be watched (table + feedback sources). */
  knownIps: () => string[];
  /** IPs currently sending feedback — no need to probe those. */
  sendingIps: () => Set<string>;
  /** this PC's robot-network IP, e.g. 199.199.1.236 (used for the sweep prefix). */
  localIp: () => string | undefined;
}

export class PiMonitor {
  private results = new Map<string, ProbeResult>();
  private discovered = new Set<string>(); // found by a sweep (ssh open)
  private timer: NodeJS.Timeout | null = null;
  private sweeping: Promise<number> | null = null;
  private lastSweepAt: number | null = null;

  constructor(private readonly deps: PiMonitorDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.checkKnown(), BACKGROUND_EVERY_MS);
    this.timer.unref?.();
    void this.checkKnown();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Probe known Pis that are not currently sending. */
  async checkKnown(): Promise<void> {
    const sending = this.deps.sendingIps();
    const ips = [...new Set([...this.deps.knownIps(), ...this.discovered])].filter((ip) => !sending.has(ip));
    await mapLimit(ips, 8, async (ip) => {
      this.results.set(ip, await probeHost(ip));
    });
  }

  /** Probe the whole Raspberry range once. Returns how many Pis answered. */
  sweep(): Promise<number> {
    if (this.sweeping) return this.sweeping;
    const local = this.deps.localIp();
    const prefix = local?.split(".").slice(0, 3).join(".");
    if (!prefix || prefix.split(".").length !== 3) return Promise.resolve(0);
    const ips: string[] = [];
    for (let n = SWEEP_FROM; n <= SWEEP_TO; n++) {
      const ip = `${prefix}.${n}`;
      if (ip !== local) ips.push(ip);
    }
    this.sweeping = (async () => {
      let found = 0;
      await mapLimit(ips, SWEEP_CONCURRENCY, async (ip) => {
        const r = await probeHost(ip);
        if (r.ssh) {
          this.discovered.add(ip);
          found++;
        }
        if (r.ssh || this.results.has(ip)) this.results.set(ip, r);
      });
      this.lastSweepAt = Date.now();
      return found;
    })().finally(() => {
      this.sweeping = null;
    });
    return this.sweeping;
  }

  /** Probe one IP now (manual check). */
  async check(ip: string): Promise<ProbeResult> {
    const r = await probeHost(ip);
    this.results.set(ip, r);
    return r;
  }

  get isSweeping(): boolean {
    return this.sweeping !== null;
  }

  get sweptAt(): number | null {
    return this.lastSweepAt;
  }

  watchedIps(): string[] {
    return [...new Set([...this.deps.knownIps(), ...this.discovered])];
  }

  result(ip: string): ProbeResult | undefined {
    return this.results.get(ip);
  }

  /** Forget sweep discoveries (e.g. on "forget offline"). */
  forgetDiscovered(): void {
    this.discovered.clear();
    this.results.clear();
  }
}
