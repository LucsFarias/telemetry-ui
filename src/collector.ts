/**
 * collector.ts
 * Shared backend pipeline: multicast receiver -> protobuf parse -> alerts ->
 * registry. Both the console monitor and the HTTP/SSE server use this so the
 * wiring lives in exactly one place.
 *
 * Endpoints (multicast group + port) live in mutable settings, so the collector
 * re-binds its receivers whenever they change via POST /api/config.
 */

import { loadFeedbackType, loadWrapperMessageType } from "./proto";
import { loadVisionWrapperType } from "./visionProto";
import { loadRefereeType } from "./gcProto";
import { parseFeedback } from "./parser";
import { evaluateAlerts } from "./alerts";
import { MulticastReceiver, type ReceiverStatus } from "./receiver";
import { RobotRegistry, type RobotSample, type RobotView } from "./registry";
import { CommandLog } from "./commandLog";
import { FieldRegistry, type FieldSnapshot } from "./field";
import { GcRegistry, type GcSnapshot } from "./gc";
import { CommandSender } from "./sender";
import { Recorder, REC_TYPE, logPath } from "./recorder";
import { ReplayEngine, type ReplayStatus } from "./replay";
import { ReplayBroadcaster } from "./replayBroadcast";
import { getSettings, onSettingsChange, networkChanged, type Endpoint } from "./settings";
import { OFFLINE_MODE } from "./runtime";
import { STALE_MS } from "./config";
import { RobotTable } from "./robotTable";
import { PiMonitor } from "./piMonitor";
import { resolveLocalIpSync } from "./receiver";

/**
 * A Pi counts as "sending" with the same grace as a robot counts as online
 * (STALE_MS). Over Wi-Fi multicast, a Pi can lose most packets and still get
 * one through every few seconds; a shorter window flickered it to "silent".
 */
const SENDING_MS = STALE_MS;
/** Window for the measured feedback rate. */
const RATE_WINDOW_MS = 10_000;
/** Below this fraction of the robot's own feedback rate we call the link lossy. */
const LOSSY_FRACTION = 0.5;

export type PiState = "sending" | "lossy" | "rejected" | "silent" | "down" | "unknown";

/** One Raspberry as the operator cares about it: which robot, and is it OK? */
export interface RaspberryView {
  ip: string;
  robotId: number | null; // live id, else last cached id
  idSource: "live" | "cache" | null;
  state: PiState;
  reason: string | null; // why rejected, if state = rejected
  feedbackAgeMs: number | null;
  rateHz: number | null; // feedback packets/s actually arriving (last 10 s)
  expectedHz: number | null; // what the robot sends (1000 / feedback_period_ms)
  packets: number;
  ids: number[]; // every id this Pi has reported in this session
  up: boolean | null; // host answers on the network (ssh port probe)
  rttMs: number | null;
  checkedAgoMs: number | null;
  lastSeen: string | null; // robot_table.json last_seen
}

export interface Summary {
  packets: number;
  errors: number;
  robots: number;
  online: number;
  visionPackets: number;
  visionOnline: boolean;
  gcPackets: number;
  gcOnline: boolean;
  controlActive: number;
  controlPackets: number;
  controlBlocked: number;
  visionErrors: number;
  gcErrors: number;
  silentPis: number; // Raspberries that are on but relay no feedback
}

export type StreamKey = "telemetry" | "vision" | "gameController" | "control";

/** One IP seen on the robot-feedback port (normally a Raspberry bridge). */
export interface FeedbackSource {
  address: string;
  port: number;
  lastId: number | null; // id from the last packet that decoded
  ids: number[]; // every id this IP has reported (several = main board swapped)
  packets: number;
  accepted: number;
  rejected: number; // decoded but impossible id (>= maxRobots)
  errors: number; // not a Feedback at all
  lastReason: string | null;
  firstSeenMs: number; // ms ago
  ageMs: number; // ms since last packet
}

interface SourceEntry {
  recent: number[]; // arrival times inside RATE_WINDOW_MS
  periodMs: number; // robot-reported feedback period (0 = old firmware)
  address: string;
  port: number;
  lastId: number | null;
  ids: Set<number>;
  packets: number;
  accepted: number;
  rejected: number;
  errors: number;
  lastReason: string | null;
  firstSeen: number;
  lastSeen: number;
}
export type NetworkStatus = Record<StreamKey, ReceiverStatus | { error: string }>;

export class Collector {
  private readonly registry = new RobotRegistry();
  private readonly field = new FieldRegistry();
  private readonly gc = new GcRegistry();
  // display-only "last command per robot" (local sender, other PCs, replay)
  private readonly commandLog = new CommandLog();
  private readonly Feedback = loadFeedbackType();
  private readonly WrapperMessage = loadWrapperMessageType();
  private readonly VisionWrapper = loadVisionWrapperType();
  private readonly Referee = loadRefereeType();
  private readonly commander = new CommandSender();
  private readonly recorder = new Recorder();
  private readonly replayBroadcaster = new ReplayBroadcaster();

  private replayEngine: ReplayEngine | null = null;

  private telemetryReceiver: MulticastReceiver | null = null;
  private controlReceiver: MulticastReceiver | null = null;
  private visionReceiver: MulticastReceiver | null = null;
  private gcReceiver: MulticastReceiver | null = null;

  private packets = 0;
  private errors = 0;
  private visionErrors = 0;
  private gcErrors = 0;
  private reopenTimer: NodeJS.Timeout | null = null;
  // serialises socket (re)binds so the retry timer never races a settings rebind
  private netQueue: Promise<void> = Promise.resolve();
  private openErrors: Partial<Record<StreamKey, string>> = {};
  private sources = new Map<string, SourceEntry>();
  // shared with ssl-pi src/namingResolution.py (generated/namingResolution/robot_table.json)
  readonly robotTable = new RobotTable();
  readonly pis = new PiMonitor({
    knownIps: () => [
      ...this.robotTable.view().entries.map((e) => e.ip),
      ...this.sources.keys(),
    ],
    sendingIps: () => {
      const now = performance.now();
      return new Set([...this.sources.values()].filter((s) => now - s.lastSeen < SENDING_MS).map((s) => s.address));
    },
    localIp: () => resolveLocalIpSync(getSettings().network.telemetry.interfaceIp) ?? (this.localIp || undefined),
  });
  private localIp = "";
  private unsubscribeSettings: (() => void) | null = null;
  private unsubscribeVisionFilter: (() => void) | null = null;

  async start(): Promise<void> {
    // vision filter applies to live and replay alike, offline mode included
    this.field.setFilter(getSettings().visionFilter);
    this.unsubscribeVisionFilter = onSettingsChange((next) => this.field.setFilter(next.visionFilter));

    if (OFFLINE_MODE) {
      console.log("collector running in offline analysis mode");
      return;
    }

    const net = getSettings().network;

    this.telemetryReceiver = await this.tryOpenTelemetry(net.telemetry);
    this.visionReceiver = await this.openVision(net.vision);
    this.gcReceiver = await this.openGc(net.gameController);

    // outbound control (fail-safe: stops if the browser stops setting commands)
    await this.commander.start();
    this.commander.setPacketTap((payload) => {
      this.recorder.append(REC_TYPE.command, payload);
      this.observeCommand(payload, "local");
    });
    this.controlReceiver = await this.openControl(net.control);
    await this.replayBroadcaster.start();
    this.pis.start();

    // A receiver that failed to bind (adapter down at boot, port briefly busy)
    // used to stay dead until restart. Retry the missing ones periodically.
    this.reopenTimer = setInterval(() => void this.reopenMissing(), 5000);
    this.reopenTimer.unref?.();

    // re-bind receivers / sender when the user edits the network settings
    this.unsubscribeSettings = onSettingsChange((next, prev) => {
      // turning the game on mid-replay: unload it so live state takes over
      if (next.gameOn && !prev.gameOn && this.replayEngine) this.unloadReplay();
      this.replayBroadcaster.applySettings();
      if (!networkChanged(next, prev)) return;
      void this.applyNetwork();
    });
  }

  private async tryOpenTelemetry(ep: Endpoint): Promise<MulticastReceiver | null> {
    try {
      const rx = await this.openTelemetry(ep);
      delete this.openErrors.telemetry;
      return rx;
    } catch (e) {
      this.openErrors.telemetry = (e as Error).message;
      console.error("telemetry receiver unavailable (will retry):", (e as Error).message);
      return null;
    }
  }

  /** Re-try any receiver that is currently not bound. */
  private reopenMissing(): Promise<void> {
    if (this.telemetryReceiver && this.visionReceiver && this.gcReceiver && this.controlReceiver) return Promise.resolve();
    return this.enqueueNet(async () => {
      const net = getSettings().network;
      if (!this.telemetryReceiver) this.telemetryReceiver = await this.tryOpenTelemetry(net.telemetry);
      if (!this.visionReceiver) this.visionReceiver = await this.openVision(net.vision);
      if (!this.gcReceiver) this.gcReceiver = await this.openGc(net.gameController);
      if (!this.controlReceiver) this.controlReceiver = await this.openControl(net.control);
    });
  }

  private touchSource(address: string, port: number): SourceEntry {
    const now = performance.now();
    let src = this.sources.get(address);
    if (!src) {
      src = { address, port, lastId: null, ids: new Set(), packets: 0, accepted: 0, rejected: 0, errors: 0, lastReason: null, firstSeen: now, lastSeen: now, recent: [], periodMs: 0 };
      this.sources.set(address, src);
      console.log(`feedback source discovered: ${address}:${port}`);
    }
    src.port = port;
    src.packets++;
    src.recent.push(now);
    while (src.recent.length && now - src.recent[0] > RATE_WINDOW_MS) src.recent.shift();
    src.lastSeen = now;
    return src;
  }

  /** Every IP that has sent anything to the robot-feedback port, newest first. */
  feedbackSources(): FeedbackSource[] {
    const now = performance.now();
    return [...this.sources.values()]
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .map((s) => ({
        address: s.address,
        port: s.port,
        lastId: s.lastId,
        ids: [...s.ids].sort((a, b) => a - b),
        packets: s.packets,
        accepted: s.accepted,
        rejected: s.rejected,
        errors: s.errors,
        lastReason: s.lastReason,
        firstSeenMs: Math.round(now - s.firstSeen),
        ageMs: Math.round(now - s.lastSeen),
      }));
  }

  /**
   * Manual "rescan": re-issue IGMP joins on every receiver, retry any receiver
   * that is not bound, and optionally forget offline robots + the source table
   * so whatever is really on the network right now shows up fresh.
   */
  async rescan(opts: { forgetOffline?: boolean } = {}): Promise<{ forgot: number[]; found: number }> {
    const forgot: number[] = [];
    if (opts.forgetOffline && !this.replayEngine) {
      for (const v of this.registry.view()) {
        if (!v.online && this.registry.forget(v.snapshot.robotId)) forgot.push(v.snapshot.robotId);
      }
      // drop only Pis that went quiet; live ones keep their counters
      const now = performance.now();
      for (const [ip, s] of this.sources) if (now - s.lastSeen >= SENDING_MS) this.sources.delete(ip);
      this.pis.forgetDiscovered();
    }
    for (const rx of [this.telemetryReceiver, this.visionReceiver, this.gcReceiver, this.controlReceiver]) {
      try { rx?.rejoinNow(); } catch (e) { console.warn("rejoin failed:", (e as Error).message); }
    }
    await this.reopenMissing();
    this.robotTable.save();
    this.robotTable.reload();
    // find Raspberries that are on but silent (not in any table yet)
    const found = OFFLINE_MODE ? 0 : await this.pis.sweep();
    await this.pis.checkKnown();
    return { forgot, found };
  }

  /** Every Raspberry we know about, merged from feedback, cache and probes. */
  raspberries(): RaspberryView[] {
    const now = performance.now();
    const table = this.robotTable.view().entries;
    const ips = new Set<string>([...this.sources.keys(), ...table.map((e) => e.ip), ...this.pis.watchedIps()]);
    const order: Record<PiState, number> = { silent: 0, lossy: 1, rejected: 2, sending: 3, down: 4, unknown: 5 };
    return [...ips]
      .map((ip): RaspberryView => {
        const src = this.sources.get(ip);
        const cached = table.find((e) => e.ip === ip);
        const probe = this.pis.result(ip);
        const age = src ? Math.round(now - src.lastSeen) : null;
        const sending = age !== null && age < SENDING_MS;
        let rateHz: number | null = null;
        let expectedHz: number | null = null;
        if (src) {
          const recent = src.recent.filter((t) => now - t <= RATE_WINDOW_MS);
          const span = Math.min(RATE_WINDOW_MS, now - src.firstSeen);
          rateHz = span >= 2000 ? Math.round((recent.length / (span / 1000)) * 10) / 10 : null;
          // firmware default is 100 ms (FEEDBACK_TIME) when it reports 0
          expectedHz = Math.round(1000 / (src.periodMs > 0 ? src.periodMs : 100));
        }
        let state: PiState;
        if (sending) {
          if (!src?.accepted || src.lastReason) state = "rejected";
          else if (rateHz !== null && expectedHz && rateHz < expectedHz * LOSSY_FRACTION) state = "lossy";
          else state = "sending";
        }
        else if (probe) state = probe.up ? "silent" : "down";
        else state = "unknown";
        const liveId = src?.lastId ?? null;
        return {
          ip,
          robotId: liveId ?? cached?.id ?? null,
          idSource: liveId !== null ? "live" : cached ? "cache" : null,
          state,
          reason: state === "rejected" ? src?.lastReason ?? null : null,
          feedbackAgeMs: age,
          rateHz,
          expectedHz,
          packets: src?.packets ?? 0,
          ids: src ? [...src.ids].sort((a, b) => a - b) : [],
          up: sending ? true : probe ? probe.up : null,
          rttMs: probe?.rttMs ?? null,
          checkedAgoMs: probe ? Date.now() - probe.checkedAt : null,
          lastSeen: cached?.last_seen ?? null,
        };
      })
      .sort((a, b) => order[a.state] - order[b.state] || (a.robotId ?? 99) - (b.robotId ?? 99) || a.ip.localeCompare(b.ip));
  }

  /** Per-stream multicast diagnostics (joined interfaces, packet age, rejoins). */
  networkStatus(): NetworkStatus {
    const one = (key: StreamKey, rx: MulticastReceiver | null) =>
      rx ? rx.status() : { error: this.openErrors[key] ?? (OFFLINE_MODE ? "offline mode" : "not bound") };
    return {
      telemetry: one("telemetry", this.telemetryReceiver),
      vision: one("vision", this.visionReceiver),
      gameController: one("gameController", this.gcReceiver),
      control: one("control", this.controlReceiver),
    };
  }

  private async openTelemetry(ep: Endpoint): Promise<MulticastReceiver> {
    const rx = new MulticastReceiver(ep.group, ep.port, ep.interfaceIp);
    try {
      this.localIp = await rx.open((data, remote) => {
        if (this.replayEngine) return; // ignore live packets while replaying
        this.recorder.append(REC_TYPE.feedback, data);
        const src = this.touchSource(remote.address, remote.port);
        try {
          const snapshot = parseFeedback(this.Feedback, data);
          src.lastId = snapshot.robotId;
          // A stray non-Feedback datagram on this port can still "decode" with
          // defaults and spawn a phantom robot; reject impossible ids.
          const maxRobots = getSettings().maxRobots;
          if (!Number.isInteger(snapshot.robotId) || snapshot.robotId < 0 || snapshot.robotId >= maxRobots) {
            src.rejected++;
            src.lastReason = `id ${snapshot.robotId} outside 0..${maxRobots - 1} (raise "max robots" in Settings if it is real)`;
            this.errors++;
            return;
          }
          src.ids.add(snapshot.robotId);
          src.accepted++;
          src.periodMs = snapshot.feedbackPeriodMs;
          src.lastReason = null;
          this.registry.ingest(snapshot, evaluateAlerts(snapshot), {
            source: remote.address,
            command: this.commandLog.get(snapshot.robotId, performance.now()),
          });
          this.robotTable.observe(snapshot.robotId, remote.address);
          this.packets++;
        } catch (e) {
          src.errors++;
          src.lastReason = `not a Feedback packet: ${(e as Error).message}`;
          this.errors++;
        }
      });
    } catch (e) {
      rx.close();
      throw e;
    }
    return rx;
  }

  private async openVision(ep: Endpoint): Promise<MulticastReceiver | null> {
    const rx = new MulticastReceiver(ep.group, ep.port, ep.interfaceIp);
    try {
      await rx.open((data) => {
        if (this.replayEngine) return;
        this.recorder.append(REC_TYPE.vision, data);
        try {
          const msg = this.VisionWrapper.decode(data);
          const pkt = this.VisionWrapper.toObject(msg, { defaults: true });
          this.field.ingest(pkt);
        } catch {
          this.visionErrors++; // malformed / non-SSL-Vision packet on the vision port
        }
      });
      delete this.openErrors.vision;
      return rx;
    } catch (e) {
      rx.close();
      this.openErrors.vision = (e as Error).message;
      console.warn("vision receiver unavailable (will retry):", (e as Error).message);
      return null;
    }
  }

  private async openControl(ep: Endpoint): Promise<MulticastReceiver | null> {
    const rx = new MulticastReceiver(ep.group, ep.port, ep.interfaceIp);
    try {
      await rx.open((data, remote) => {
        if (this.replayEngine || this.commander.isOwnPacket(remote)) return;
        try {
          const msg = this.WrapperMessage.decode(data);
          const pkt = this.WrapperMessage.toObject(msg, { defaults: true }) as { command?: { speed?: [] } };
          if (!pkt.command) return;
          this.recorder.append(REC_TYPE.command, data);
          this.commandLog.ingestWrapper(pkt, performance.now(), "external");
        } catch {
          /* ignore malformed/non-command packets on the control endpoint */
        }
      });
      delete this.openErrors.control;
      return rx;
    } catch (e) {
      rx.close();
      this.openErrors.control = (e as Error).message;
      console.warn("control receiver unavailable (external commands will not be recorded; will retry):", (e as Error).message);
      return null;
    }
  }

  private async openGc(ep: Endpoint): Promise<MulticastReceiver | null> {
    const rx = new MulticastReceiver(ep.group, ep.port, ep.interfaceIp);
    try {
      await rx.open((data) => {
        if (this.replayEngine) return;
        this.recorder.append(REC_TYPE.referee, data);
        try {
          const msg = this.Referee.decode(data);
          // enums as string so the UI shows readable stage/command names
          const pkt = this.Referee.toObject(msg, { defaults: true, enums: String });
          this.gc.ingest(pkt);
        } catch {
          this.gcErrors++;
        }
      });
      delete this.openErrors.gameController;
      return rx;
    } catch (e) {
      rx.close();
      this.openErrors.gameController = (e as Error).message;
      console.warn("game-controller receiver unavailable (will retry):", (e as Error).message);
      return null;
    }
  }

  /** Re-open every receiver + retarget the sender to the current settings. */
  private applyNetwork(): Promise<void> {
    return this.enqueueNet(() => this.rebindAll());
  }

  private enqueueNet(job: () => Promise<void>): Promise<void> {
    this.netQueue = this.netQueue.then(job).catch((e) => console.error("network rebind error:", e));
    return this.netQueue;
  }

  private async rebindAll(): Promise<void> {
    const net = getSettings().network;
    try { this.telemetryReceiver?.close(); } catch { /* ignore */ }
    try { this.controlReceiver?.close(); } catch { /* ignore */ }
    try { this.visionReceiver?.close(); } catch { /* ignore */ }
    try { this.gcReceiver?.close(); } catch { /* ignore */ }
    this.telemetryReceiver = null;
    this.controlReceiver = null;
    this.visionReceiver = null;
    this.gcReceiver = null;
    this.commander.setEndpoint(net.control);
    this.telemetryReceiver = await this.tryOpenTelemetry(net.telemetry);
    this.controlReceiver = await this.openControl(net.control);
    this.visionReceiver = await this.openVision(net.vision);
    this.gcReceiver = await this.openGc(net.gameController);
    this.replayBroadcaster.applySettings();
    console.log(
      `net re-bound: telemetry=${net.telemetry.group}:${net.telemetry.port}@${net.telemetry.interfaceIp ?? "auto"}` +
        ` vision=${net.vision.group}:${net.vision.port}@${net.vision.interfaceIp ?? "auto"}` +
        ` gc=${net.gameController.group}:${net.gameController.port}@${net.gameController.interfaceIp ?? "auto"}` +
        ` control=${net.control.group}:${net.control.port}@${net.control.interfaceIp ?? "auto"}`,
    );
  }

  stop(): void {
    if (this.unsubscribeSettings) this.unsubscribeSettings();
    if (this.unsubscribeVisionFilter) this.unsubscribeVisionFilter();
    if (this.reopenTimer) { clearInterval(this.reopenTimer); this.reopenTimer = null; }
    this.pis.stop();
    this.robotTable.save();
    try { this.telemetryReceiver?.close(); } catch { /* ignore */ }
    try { this.controlReceiver?.close(); } catch { /* ignore */ }
    try { this.visionReceiver?.close(); } catch { /* ignore */ }
    try { this.gcReceiver?.close(); } catch { /* ignore */ }
    this.commander.stop();
    this.replayBroadcaster.stop();
    try { this.recorder.stop(); } catch { /* ignore */ }
    if (this.replayEngine) { try { this.replayEngine.close(); } catch { /* ignore */ } }
  }

  /** Clock every registry view uses: replay ms while replaying, performance.now() live. */
  private clockNow(): number {
    return this.replayEngine ? this.replayEngine.currentMs() : performance.now();
  }

  view(): RobotView[] {
    const now = this.clockNow();
    return this.registry.view(undefined, now).map((v) => ({
      ...v,
      command: this.commandLog.get(v.snapshot.robotId, now),
    }));
  }

  /** Feedback samples newer than `afterSeq` (for the SSE stream; see registry.ts). */
  samplesSince(afterSeq: number): RobotSample[] {
    return this.registry.samplesSince(afterSeq);
  }

  get latestSampleSeq(): number {
    return this.registry.latestSeq;
  }

  fieldView(): FieldSnapshot {
    return this.replayEngine
      ? this.field.view(undefined, this.replayEngine.currentMs())
      : this.field.view();
  }

  gcView(): GcSnapshot {
    return this.gc.view(undefined, this.clockNow());
  }

  private observeCommand(payload: Buffer, source: "local" | "external"): void {
    try {
      const msg = this.WrapperMessage.decode(payload);
      this.commandLog.ingestWrapper(this.WrapperMessage.toObject(msg, { defaults: true }), performance.now(), source);
    } catch {
      /* our own encoder produced it; a decode failure only loses the display */
    }
  }

  get commands(): CommandSender {
    return this.commander;
  }

  get record(): Recorder {
    return this.recorder;
  }

  // ---- replay ----
  replayStatus(): ReplayStatus | null {
    return this.replayEngine ? this.replayEngine.status() : null;
  }

  async loadReplay(id: string, name: string): Promise<void> {
    // safety: never replay while a live match is on — replay would overwrite
    // the live field / GC / robot view and mislead operators during a game.
    if (!OFFLINE_MODE && getSettings().gameOn) throw new Error("cannot replay while the game is on");
    const p = logPath(id);
    if (!p) throw new Error("log not found");
    // stop any live recording — replay would loop it back through the taps
    if (this.recorder.isRecording()) this.recorder.stop();
    this.commander.clearAll();
    if (this.replayEngine) this.replayEngine.close();
    // wipe live-derived state so the replay starts from a clean slate
    this.registry.clear();
    this.field.clear();
    this.gc.clear();
    this.commandLog.clear();
    const engine = new ReplayEngine(p, id, name, {
      robots: this.registry,
      field: this.field,
      gc: this.gc,
      commands: this.commandLog,
      Feedback: this.Feedback,
      VisionWrapper: this.VisionWrapper,
      Referee: this.Referee,
      WrapperMessage: this.WrapperMessage,
      broadcast: (type, payload) => this.replayBroadcaster.send(type, payload),
      reset: () => {
        this.registry.clear();
        this.field.clear();
        this.gc.clear();
        this.commandLog.clear();
      },
    });
    await engine.open();
    this.replayEngine = engine;
  }

  unloadReplay(): void {
    if (!this.replayEngine) return;
    this.replayEngine.close();
    this.replayEngine = null;
    // clear state so the UI doesn't show stale replay values as if they were live
    this.registry.clear();
    this.field.clear();
    this.gc.clear();
    this.commandLog.clear();
  }

  replayPlay(): void { this.replayEngine?.play(); }
  replayPause(): void { this.replayEngine?.pause(); }
  replaySeek(ms: number): void { this.replayEngine?.seek(ms); }
  replaySetSpeed(s: number): void { this.replayEngine?.setSpeed(s); }

  summary(): Summary {
    // replay uses the recording clock, so a paused replay "holds" naturally
    // (ages stop growing) and a seek shows robots as they were at that moment
    const now = this.clockNow();
    const views = this.registry.view(undefined, now);
    const field = this.replayEngine
      ? this.field.view(undefined, this.replayEngine.currentMs())
      : this.field.view();
    const gc = this.gc.view(undefined, now);
    const cmd = this.commander.status();
    return {
      packets: this.packets,
      errors: this.errors,
      robots: views.length,
      online: views.filter((v) => v.online).length,
      visionPackets: this.field.packetCount,
      visionOnline: field.online,
      gcPackets: this.gc.packetCount,
      gcOnline: gc.online,
      controlActive: cmd.active,
      controlPackets: cmd.packets,
      controlBlocked: cmd.blocked,
      visionErrors: this.visionErrors,
      gcErrors: this.gcErrors,
      silentPis: this.raspberries().filter((p) => p.state === "silent").length,
    };
  }

  get interface(): string {
    return OFFLINE_MODE ? "offline" : this.localIp;
  }
}
