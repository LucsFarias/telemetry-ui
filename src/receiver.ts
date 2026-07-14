/**
 * receiver.ts
 * MulticastReceiver: joins a UDP multicast group and delivers raw datagrams.
 * Knows nothing about protobuf — only bytes. Mirrors
 * telemetry_monitor/network/receiver.py (incl. local-IP interface resolution).
 */

import dgram, { type RemoteInfo } from "node:dgram";
import os from "node:os";
import { MULTICAST_GROUP, RECEIVE_PORT } from "./config";

export type PacketHandler = (data: Buffer, remote: RemoteInfo) => void;

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  label: string;
}

export function listNetworkInterfaces(): NetworkInterfaceInfo[] {
  const out: NetworkInterfaceInfo[] = [];
  for (const [name, infos] of Object.entries(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.family !== "IPv4" || info.internal) continue;
      out.push({ name, address: info.address, label: `${name} (${info.address})` });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.address.localeCompare(b.address));
}

function isLocalInterfaceIp(ip: string | undefined): ip is string {
  return !!ip && listNetworkInterfaces().some((iface) => iface.address === ip);
}

function sameIpv4Subnet(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const ap = a.split(".");
  const bp = b.split(".");
  return ap.length === 4 && bp.length === 4 && ap[0] === bp[0] && ap[1] === bp[1] && ap[2] === bp[2];
}

/**
 * Discovers the default outbound interface IP without sending a packet.
 * Falls back to loopback when no network is available.
 */
export function resolveLocalIp(preferredIp?: string): Promise<string> {
  const resolved = resolveLocalIpSync(preferredIp);
  if (resolved) return Promise.resolve(resolved);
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

export function resolveLocalIpSync(preferredIp?: string): string | undefined {
  if (isLocalInterfaceIp(preferredIp)) return preferredIp;
  const replacement = listNetworkInterfaces().find((iface) => sameIpv4Subnet(preferredIp, iface.address));
  return replacement?.address;
}

export class MulticastReceiver {
  private sock: dgram.Socket | null = null;

  constructor(
    private readonly group: string = MULTICAST_GROUP,
    private readonly port: number = RECEIVE_PORT,
    private readonly interfaceIp?: string,
  ) {}

  async open(onPacket: PacketHandler): Promise<string> {
    const localIp = await resolveLocalIp(this.interfaceIp);
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    this.sock = sock;

    sock.on("message", (msg, remote) => onPacket(msg, remote));
    sock.on("error", (err) => console.error("socket error:", err));

    await new Promise<void>((resolve, reject) => {
      sock.once("error", reject);
      sock.bind(this.port, () => {
        const explicitInterface = isLocalInterfaceIp(this.interfaceIp);
        if (explicitInterface && localIp && localIp !== "127.0.0.1") {
          try {
            sock.addMembership(this.group, localIp);
            sock.setMulticastInterface(localIp);
            resolve();
            return;
          } catch (e) {
            reject(e);
            return;
          }
        }

        try {
          // Auto mode: let the OS choose the multicast interface.
          sock.addMembership(this.group);
        } catch (e) {
          reject(e);
          return;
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
