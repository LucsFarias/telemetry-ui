/**
 * sender.ts
 * Outbound UDP-multicast command sender. Owns a per-robot "target velocity"
 * map (populated from the browser via POST /api/control) and re-emits it as
 * ssl.WrapperMessage{command: CommandList{speed:[Speed{...}]}} at CONTROL_SEND_HZ
 * to CONTROL_GROUP:CONTROL_PORT — matching ssl-embedded/python/scripts/test.py.
 *
 * A command that has not been refreshed in CONTROL_STALE_MS is auto-dropped
 * (fail-safe stop) so the robot does not keep moving if the browser dies.
 */

import dgram, { type RemoteInfo } from "node:dgram";
import type protobuf from "protobufjs";
import { CONTROL_SEND_HZ, CONTROL_STALE_MS } from "../config/constants";
import { loadWrapperMessageType } from "../proto/proto";
import { listNetworkInterfaces, resolveLocalIp, resolveLocalIpSync } from "../connection/receiver";
import { getSettings, type Endpoint } from "../config/settings";

/**
 * Speed.kickStrength is the kicker solenoid pulse width in milliseconds:
 * ssl-embedded Kicker::front/chip fire for 1000 * max(kickStrength, 1) µs,
 * so anything below 1 is a 1 ms (weakest) kick. 7 ms is the firmware max
 * (TestKickConstants::InitialKickStrength).
 */
export const KICK_STRENGTH_MAX_MS = 7;

export interface Command {
  id: number;
  vx: number; // m/s (field frame, per test.py convention)
  vy: number; // m/s
  w: number; // rad/s

  // persistent auxiliary flags — repeated every tick so the robot stays in state
  charge: boolean;        // charge the kicker capacitor
  dribbler: boolean;      // spin dribbler
  kickStrength: number;   // kicker pulse in ms (1..KICK_STRENGTH_MAX_MS) — Speed.kickStrength
  dribblerSpeed: number;  // 0..1 (currently ignored by the firmware: fixed PWM)

  // Kick flags. The firmware has no edge detection: while one stays true it
  // kicks again every time the ball is on the IR, the capacitor is above the
  // minimum charge and 500 ms passed since the last kick. The UI sends them as
  // short pulses to get a single kick.
  front: boolean;
  chip: boolean;

  // Requested robot feedback period (Speed.feedbackPeriodMs), 0 = robot default (100 ms).
  // The robot keeps a faster rate only while it receives commands carrying it.
  feedbackPeriodMs: number;

  updatedAt: number; // performance.now() when last touched
}

/** Fields the browser can push via POST /api/control. `active:false` clears. */
export interface CommandPatch {
  id: number;
  vx?: number;
  vy?: number;
  w?: number;
  charge?: boolean;
  dribbler?: boolean;
  kickStrength?: number;
  dribblerSpeed?: number;
  front?: boolean;
  chip?: boolean;
  feedbackPeriodMs?: number;
}

export class CommandSender {
  private readonly WrapperMessage: protobuf.Type = loadWrapperMessageType();
  private readonly commands = new Map<number, Command>();
  private sock: dgram.Socket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private packets = 0;
  private blocked = 0;
  private group: string = "";
  private port: number = 0;
  private interfaceIp: string | undefined;
  private sourcePort: number | null = null;
  private localAddresses = new Set<string>();
  private packetTap: ((payload: Buffer) => void) | null = null;

  async start(): Promise<void> {
    if (this.sock) return;
    const s = getSettings();
    const localIp = await resolveLocalIp(s.network.control.interfaceIp);
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    sock.on("error", (err) => console.error("control sender error:", err));

    await new Promise<void>((resolve) => {
      sock.bind(0, () => {
        const address = sock.address();
        this.sourcePort = typeof address === "string" ? null : address.port;
        this.refreshLocalAddresses();
        try {
          sock.setMulticastTTL(1);
          sock.setMulticastLoopback(true); // let local sniffers/monitors see our packets
          if (localIp && localIp !== "127.0.0.1") sock.setMulticastInterface(localIp);
        } catch {
          /* best-effort */
        }
        resolve();
      });
    });

    this.sock = sock;
    this.setEndpoint(s.network.control);
    this.timer = setInterval(() => this.tick(), Math.round(1000 / CONTROL_SEND_HZ));
  }

  /** Switch outbound destination live (no need to re-bind the source socket). */
  setEndpoint(endpoint: Endpoint): void {
    this.group = endpoint.group;
    this.port = endpoint.port;
    this.interfaceIp = resolveLocalIpSync(endpoint.interfaceIp) ?? endpoint.interfaceIp;
    this.refreshLocalAddresses();
    if (this.sock && this.interfaceIp) {
      try { this.sock.setMulticastInterface(this.interfaceIp); } catch { /* best-effort */ }
    }
  }

  /** True for a multicast loopback packet emitted by this sender socket. */
  isOwnPacket(remote: RemoteInfo): boolean {
    return this.sourcePort === remote.port && this.localAddresses.has(remote.address);
  }

  /** Observe each actual outbound command payload, e.g. for recordings. */
  setPacketTap(tap: ((payload: Buffer) => void) | null): void {
    this.packetTap = tap;
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.sock) {
      this.sock.close();
      this.sock = null;
    }
    this.sourcePort = null;
    this.commands.clear();
  }

  /**
   * Called by POST /api/control. Merges the patch on top of any existing
   * command for that robot (so the browser can toggle just `charge` without
   * also having to resend vx/vy/w). `front`/`chip` stay as set until a later
   * patch changes them (see the Command kick flag note).
   */
  set(patch: CommandPatch): void {
    const prev = this.commands.get(patch.id);
    const merged: Command = {
      id: patch.id,
      vx: patch.vx ?? prev?.vx ?? 0,
      vy: patch.vy ?? prev?.vy ?? 0,
      w: patch.w ?? prev?.w ?? 0,
      charge: patch.charge ?? prev?.charge ?? false,
      dribbler: patch.dribbler ?? prev?.dribbler ?? false,
      kickStrength: patch.kickStrength ?? prev?.kickStrength ?? 0,
      dribblerSpeed: patch.dribblerSpeed ?? prev?.dribblerSpeed ?? 0,
      front: patch.front ?? prev?.front ?? false,
      chip: patch.chip ?? prev?.chip ?? false,
      feedbackPeriodMs: patch.feedbackPeriodMs ?? prev?.feedbackPeriodMs ?? 0,
      updatedAt: performance.now(),
    };
    this.commands.set(patch.id, merged);
    // Send once immediately so UI key changes are not delayed until the next
    // periodic 100 Hz tick.
    this.tick();
  }

  clear(id: number): void {
    this.commands.delete(id);
  }

  clearAll(): void {
    this.commands.clear();
  }

  status(): { active: number; packets: number; blocked: number } {
    return { active: this.commands.size, packets: this.packets, blocked: this.blocked };
  }

  private tick(): void {
    if (!this.sock) return;

    const now = performance.now();
    // drop stale commands
    for (const [id, c] of this.commands) {
      if (now - c.updatedAt > CONTROL_STALE_MS) this.commands.delete(id);
    }
    if (!this.commands.size) return;

    // safety lock: while the game is on, refuse to forward robot commands.
    // Drop the command map so a released game-on doesn't fire a stale command,
    // and record how many packets we blocked for observability.
    if (getSettings().gameOn) {
      this.blocked += this.commands.size;
      this.commands.clear();
      return;
    }

    const speeds = [...this.commands.values()].map((c) => {
      const s = {
        id: c.id,
        vx: c.vx,
        vy: c.vy,
        w: c.w,
        charge: c.charge,
        dribbler: c.dribbler,
        kickStrength: c.kickStrength,
        dribblerSpeed: c.dribblerSpeed,
        front: c.front,
        chip: c.chip,
        feedbackPeriodMs: c.feedbackPeriodMs,
      };
      return s;
    });

    const payload = {
      command: { speed: speeds },
    };
    const msg = this.WrapperMessage.create(payload);
    const buf = Buffer.from(this.WrapperMessage.encode(msg).finish());
    this.packetTap?.(buf);

    this.sock.send(buf, 0, buf.length, this.port, this.group, (err) => {
      if (err) console.error("control send error:", err.message);
      else this.packets++;
    });
  }

  private refreshLocalAddresses(): void {
    this.localAddresses = new Set(listNetworkInterfaces().map((iface) => iface.address));
    this.localAddresses.add("127.0.0.1");
  }
}
