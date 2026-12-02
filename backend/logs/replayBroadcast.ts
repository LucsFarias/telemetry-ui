/**
 * replayBroadcast.ts
 * Optional UDP output for replayed SSL-Vision and Game-Controller packets.
 * Replay normally feeds only the in-memory UI registries; when enabled, this
 * re-emits the original recorded bytes to separate endpoints so external tools
 * can consume a replay without colliding with official live ports.
 */

import dgram from "node:dgram";
import { REC_TYPE } from "./recorder";
import { resolveLocalIp, resolveLocalIpSync } from "../connection/receiver";
import { getSettings, type Endpoint } from "../config/settings";

export class ReplayBroadcaster {
  private sock: dgram.Socket | null = null;
  private vision: Endpoint = { group: "", port: 0 };
  private gameController: Endpoint = { group: "", port: 0 };
  private packets = 0;
  private errors = 0;

  async start(): Promise<void> {
    if (this.sock) return;
    const localIp = await resolveLocalIp();
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    sock.on("error", (err) => {
      this.errors++;
      console.error("replay broadcast socket error:", err.message);
    });
    await new Promise<void>((resolve) => {
      sock.bind(0, () => {
        try {
          sock.setMulticastTTL(1);
          sock.setMulticastLoopback(true);
          if (localIp && localIp !== "127.0.0.1") sock.setMulticastInterface(localIp);
        } catch {
          /* best-effort */
        }
        resolve();
      });
    });
    this.sock = sock;
    this.applySettings();
  }

  applySettings(): void {
    const net = getSettings().network;
    this.vision = net.replayVision;
    this.gameController = net.replayGameController;
  }

  stop(): void {
    if (this.sock) {
      this.sock.close();
      this.sock = null;
    }
  }

  send(type: number, payload: Buffer): void {
    if (!this.sock || !getSettings().replayBroadcast) return;
    const endpoint = type === REC_TYPE.vision
      ? this.vision
      : type === REC_TYPE.referee
        ? this.gameController
        : null;
    if (!endpoint) return;
    const interfaceIp = resolveLocalIpSync(endpoint.interfaceIp) ?? endpoint.interfaceIp;
    if (interfaceIp) {
      try { this.sock.setMulticastInterface(interfaceIp); } catch { /* best-effort */ }
    }
    this.sock.send(payload, 0, payload.length, endpoint.port, endpoint.group, (err) => {
      if (err) {
        this.errors++;
        console.error("replay broadcast send error:", err.message);
      } else {
        this.packets++;
      }
    });
  }

  status(): { packets: number; errors: number } {
    return { packets: this.packets, errors: this.errors };
  }
}
