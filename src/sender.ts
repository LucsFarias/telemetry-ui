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

import dgram from "node:dgram";
import type protobuf from "protobufjs";
import {
  CONTROL_GROUP,
  CONTROL_PORT,
  CONTROL_SEND_HZ,
  CONTROL_STALE_MS,
} from "./config";
import { loadWrapperMessageType } from "./proto";
import { resolveLocalIp } from "./receiver";

export interface Command {
  id: number;
  vx: number; // m/s (field frame, per test.py convention)
  vy: number; // m/s
  w: number; // rad/s
  updatedAt: number; // performance.now() when last touched
}

export class CommandSender {
  private readonly WrapperMessage: protobuf.Type = loadWrapperMessageType();
  private readonly commands = new Map<number, Command>();
  private sock: dgram.Socket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private packets = 0;

  async start(): Promise<void> {
    if (this.sock) return;
    const localIp = await resolveLocalIp();
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    sock.on("error", (err) => console.error("control sender error:", err));

    await new Promise<void>((resolve) => {
      sock.bind(0, () => {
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
    this.timer = setInterval(() => this.tick(), Math.round(1000 / CONTROL_SEND_HZ));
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
    this.commands.clear();
  }

  /** Called by POST /api/control. Zero vx/vy/w or clear() to stop. */
  set(cmd: { id: number; vx: number; vy: number; w: number }): void {
    this.commands.set(cmd.id, {
      id: cmd.id,
      vx: cmd.vx,
      vy: cmd.vy,
      w: cmd.w,
      updatedAt: performance.now(),
    });
  }

  clear(id: number): void {
    this.commands.delete(id);
  }

  clearAll(): void {
    this.commands.clear();
  }

  status(): { active: number; packets: number } {
    return { active: this.commands.size, packets: this.packets };
  }

  private tick(): void {
    if (!this.sock) return;

    const now = performance.now();
    // drop stale commands
    for (const [id, c] of this.commands) {
      if (now - c.updatedAt > CONTROL_STALE_MS) this.commands.delete(id);
    }
    if (!this.commands.size) return;

    const speeds = [...this.commands.values()].map((c) => ({
      id: c.id,
      vx: c.vx,
      vy: c.vy,
      w: c.w,
    }));

    const payload = {
      command: { speed: speeds },
    };
    const msg = this.WrapperMessage.create(payload);
    const buf = this.WrapperMessage.encode(msg).finish();

    this.sock.send(buf, 0, buf.length, CONTROL_PORT, CONTROL_GROUP, (err) => {
      if (err) console.error("control send error:", err.message);
      else this.packets++;
    });
  }
}
