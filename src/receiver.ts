/**
 * receiver.ts
 * MulticastReceiver: joins a UDP multicast group and delivers raw datagrams.
 * Knows nothing about protobuf — only bytes. Mirrors
 * telemetry_monitor/network/receiver.py (incl. local-IP interface resolution).
 */

import dgram from "node:dgram";
import { MULTICAST_GROUP, RECEIVE_PORT } from "./config";

export type PacketHandler = (data: Buffer) => void;

/**
 * Discovers the default outbound interface IP without sending a packet.
 * Falls back to loopback when no network is available.
 */
export function resolveLocalIp(): Promise<string> {
  return new Promise((resolve) => {
    const probe = dgram.createSocket("udp4");
    probe.once("error", () => {
      try {
        probe.close();
      } catch {
        /* ignore */
      }
      resolve("127.0.0.1");
    });
    try {
      probe.connect(80, "8.8.8.8", () => {
        const ip = probe.address().address;
        probe.close();
        resolve(ip);
      });
    } catch {
      resolve("127.0.0.1");
    }
  });
}

export class MulticastReceiver {
  private sock: dgram.Socket | null = null;

  constructor(
    private readonly group: string = MULTICAST_GROUP,
    private readonly port: number = RECEIVE_PORT,
  ) {}

  async open(onPacket: PacketHandler): Promise<string> {
    const localIp = await resolveLocalIp();
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    this.sock = sock;

    sock.on("message", (msg) => onPacket(msg));
    sock.on("error", (err) => console.error("socket error:", err));

    await new Promise<void>((resolve, reject) => {
      sock.once("error", reject);
      sock.bind(this.port, () => {
        try {
          sock.addMembership(this.group, localIp);
        } catch {
          // fallback: let the OS pick the interface
          sock.addMembership(this.group);
        }
        resolve();
      });
    });

    return localIp;
  }

  close(): void {
    if (this.sock) {
      this.sock.close();
      this.sock = null;
    }
  }
}
