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
import { MulticastReceiver } from "./receiver";
import { RobotRegistry, type RobotView } from "./registry";
import { FieldRegistry, type FieldSnapshot } from "./field";
import { GcRegistry, type GcSnapshot } from "./gc";
import { CommandSender } from "./sender";
import { Recorder, REC_TYPE, logPath } from "./recorder";
import { ReplayEngine, type ReplayStatus } from "./replay";
import { ReplayBroadcaster } from "./replayBroadcast";
import { getSettings, onSettingsChange, networkChanged, type Endpoint } from "./settings";
import { OFFLINE_MODE } from "./runtime";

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
}

export class Collector {
  private readonly registry = new RobotRegistry();
  private readonly field = new FieldRegistry();
  private readonly gc = new GcRegistry();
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
  private localIp = "";
  private unsubscribeSettings: (() => void) | null = null;

  async start(): Promise<void> {
    if (OFFLINE_MODE) {
      console.log("collector running in offline analysis mode");
      return;
    }

    const net = getSettings().network;

    this.telemetryReceiver = await this.openTelemetry(net.telemetry);
    this.visionReceiver = await this.openVision(net.vision);
    this.gcReceiver = await this.openGc(net.gameController);

    // outbound control (fail-safe: stops if the browser stops setting commands)
    await this.commander.start();
    this.commander.setPacketTap((payload) => this.recorder.append(REC_TYPE.command, payload));
    this.controlReceiver = await this.openControl(net.control);
    await this.replayBroadcaster.start();

    // re-bind receivers / sender when the user edits the network settings
    this.unsubscribeSettings = onSettingsChange((next, prev) => {
      // turning the game on mid-replay: unload it so live state takes over
      if (next.gameOn && !prev.gameOn && this.replayEngine) this.unloadReplay();
      this.replayBroadcaster.applySettings();
      if (!networkChanged(next, prev)) return;
      void this.applyNetwork();
    });
  }

  private async openTelemetry(ep: Endpoint): Promise<MulticastReceiver> {
    const rx = new MulticastReceiver(ep.group, ep.port, ep.interfaceIp);
    this.localIp = await rx.open((data) => {
      if (this.replayEngine) return; // ignore live packets while replaying
      this.recorder.append(REC_TYPE.feedback, data);
      try {
        const snapshot = parseFeedback(this.Feedback, data);
        this.registry.ingest(snapshot, evaluateAlerts(snapshot));
        this.packets++;
      } catch {
        this.errors++;
      }
    });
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
          /* ignore malformed vision packets */
        }
      });
      return rx;
    } catch (e) {
      console.warn("vision receiver unavailable (field view disabled):", (e as Error).message);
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
          const pkt = this.WrapperMessage.toObject(msg) as { command?: unknown };
          if (!pkt.command) return;
          this.recorder.append(REC_TYPE.command, data);
        } catch {
          /* ignore malformed/non-command packets on the control endpoint */
        }
      });
      return rx;
    } catch (e) {
      console.warn("control receiver unavailable (external commands will not be recorded):", (e as Error).message);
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
          /* ignore malformed referee packets */
        }
      });
      return rx;
    } catch (e) {
      console.warn("game-controller receiver unavailable:", (e as Error).message);
      return null;
    }
  }

  /** Re-open every receiver + retarget the sender to the current settings. */
  private async applyNetwork(): Promise<void> {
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
    try {
      this.telemetryReceiver = await this.openTelemetry(net.telemetry);
    } catch (e) {
      console.error("telemetry re-bind failed:", (e as Error).message);
    }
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
    try { this.telemetryReceiver?.close(); } catch { /* ignore */ }
    try { this.controlReceiver?.close(); } catch { /* ignore */ }
    try { this.visionReceiver?.close(); } catch { /* ignore */ }
    try { this.gcReceiver?.close(); } catch { /* ignore */ }
    this.commander.stop();
    this.replayBroadcaster.stop();
    try { this.recorder.stop(); } catch { /* ignore */ }
    if (this.replayEngine) { try { this.replayEngine.close(); } catch { /* ignore */ } }
  }

  view(): RobotView[] {
    return this.registry.view(this.viewStaleMs());
  }

  fieldView(): FieldSnapshot {
    return this.replayEngine
      ? this.field.view(undefined, this.replayEngine.currentMs())
      : this.field.view();
  }

  gcView(): GcSnapshot {
    return this.gc.view(this.viewStaleMs());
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
    const engine = new ReplayEngine(p, id, name, {
      robots: this.registry,
      field: this.field,
      gc: this.gc,
      Feedback: this.Feedback,
      VisionWrapper: this.VisionWrapper,
      Referee: this.Referee,
      broadcast: (type, payload) => this.replayBroadcaster.send(type, payload),
      reset: () => {
        this.registry.clear();
        this.field.clear();
        this.gc.clear();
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
  }

  replayPlay(): void { this.replayEngine?.play(); }
  replayPause(): void { this.replayEngine?.pause(); }
  replaySeek(ms: number): void { this.replayEngine?.seek(ms); }
  replaySetSpeed(s: number): void { this.replayEngine?.setSpeed(s); }

  private viewStaleMs(): number | undefined {
    return this.replayEngine && !this.replayEngine.isPlaying() ? Number.POSITIVE_INFINITY : undefined;
  }

  summary(): Summary {
    const staleMs = this.viewStaleMs();
    const views = this.registry.view(staleMs);
    const field = this.replayEngine
      ? this.field.view(undefined, this.replayEngine.currentMs())
      : this.field.view();
    const gc = this.gc.view(staleMs);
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
    };
  }

  get interface(): string {
    return OFFLINE_MODE ? "offline" : this.localIp;
  }
}
