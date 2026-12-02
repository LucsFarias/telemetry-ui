/**
 * receiver.ts
 * MulticastReceiver: joins a UDP multicast group and delivers raw datagrams.
 * Knows nothing about protobuf — only bytes. Mirrors
 * telemetry_monitor/network/receiver.py (incl. local-IP interface resolution).
 *
 * Robustness (field-tested failure modes):
 *  - "Auto" mode joins the group on EVERY real IPv4 interface instead of letting
 *    the OS pick one. On Windows the OS default is often a virtual adapter
 *    (WSL / Hyper-V vEthernet, VPN, Topaz loopback), so SSL-Vision on the field
 *    network was silently never received.
 *  - A watchdog re-joins the group when the interface list changes (cable
 *    plugged in after start, Wi-Fi reconnect, DHCP renew) and periodically
 *    re-issues IGMP joins while the stream is silent. Windows drops multicast
 *    memberships when an adapter bounces and Node never rejoins on its own,
 *    which made vision "sometimes" stop until the backend was restarted.
 */

import dgram, { type RemoteInfo } from "node:dgram";
import os from "node:os";
import { MULTICAST_GROUP, RECEIVE_PORT } from "../config/constants";

export type PacketHandler = (data: Buffer, remote: RemoteInfo) => void;

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  label: string;
  virtual: boolean;
}

export interface ReceiverStatus {
  group: string;
  port: number;
  mode: "auto" | "explicit";
  requestedIp: string | null;
  joined: string[];
  packets: number;
  ageMs: number | null;
  rejoins: number;
  lastError: string | null;
}

/** Adapters that are almost never the robot/field network. */
const VIRTUAL_NAME = /(vethernet|wsl|hyper-v|virtualbox|vmware|vmnet|docker|loopback|npcap|tap-|utun|veth|zerotier|tailscale|hamachi|bluetooth)/i;

function isVirtual(name: string, address: string): boolean {
  return VIRTUAL_NAME.test(name) || address.startsWith("169.254.");
}

export function listNetworkInterfaces(): NetworkInterfaceInfo[] {
  const out: NetworkInterfaceInfo[] = [];
  for (const [name, infos] of Object.entries(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.family !== "IPv4" || info.internal) continue;
      const virtual = isVirtual(name, info.address);
      out.push({ name, address: info.address, virtual, label: `${name} (${info.address})${virtual ? " · virtual" : ""}` });
    }
  }
  // real adapters first, then alphabetical
  return out.sort(
    (a, b) => Number(a.virtual) - Number(b.virtual) || a.name.localeCompare(b.name) || a.address.localeCompare(b.address),
  );
}

/** Real (non-virtual) adapters; falls back to everything if none qualify. */
export function realInterfaces(): NetworkInterfaceInfo[] {
  const all = listNetworkInterfaces();
  const real = all.filter((iface) => !iface.virtual);
  return real.length ? real : all;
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

/** How often the watchdog checks interfaces / stream silence. */
const WATCHDOG_MS = 2000;
/** Re-issue IGMP joins at most this often while a joined stream is silent. */
const SILENT_REJOIN_MS = 4000;

export class MulticastReceiver {
  private sock: dgram.Socket | null = null;
  private watchdog: NodeJS.Timeout | null = null;
  private joined = new Set<string>(); // interface IPs with an active membership
  private ifaceKey = "";
  private packets = 0;
  private lastPacket = 0;
  private lastRejoin = 0;
  private rejoins = 0;
  private lastError: string | null = null;

  constructor(
    private readonly group: string = MULTICAST_GROUP,
    private readonly port: number = RECEIVE_PORT,
    private readonly interfaceIp?: string,
  ) {}

  async open(onPacket: PacketHandler): Promise<string> {
    const localIp = await resolveLocalIp(this.interfaceIp);
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    this.sock = sock;

    sock.on("message", (msg, remote) => {
      this.packets++;
      this.lastPacket = performance.now();
      onPacket(msg, remote);
    });
    sock.on("error", (err) => {
      this.lastError = err.message;
      console.error(`socket error (${this.group}:${this.port}):`, err.message);
    });

    await new Promise<void>((resolve, reject) => {
      sock.once("error", reject);
      sock.bind(this.port, () => {
        sock.off("error", reject);
        try {
          this.syncMemberships(false);
        } catch (e) {
          reject(e);
          return;
        }
        if (!this.joined.size) {
          reject(new Error(`could not join ${this.group} on any interface: ${this.lastError ?? "unknown"}`));
          return;
        }
        resolve();
      });
    });

    this.lastRejoin = performance.now();
    this.watchdog = setInterval(() => this.tickWatchdog(), WATCHDOG_MS);
    this.watchdog.unref?.();
    return localIp;
  }

  /** Interfaces this receiver SHOULD be joined on right now. */
  private targetInterfaces(): string[] {
    const explicit = resolveLocalIpSync(this.interfaceIp);
    if (this.interfaceIp && explicit) return [explicit];
    // auto mode (or the configured IP vanished with no same-subnet replacement)
    return realInterfaces().map((iface) => iface.address);
  }

  /**
   * Bring memberships in line with the current interface list. When `force`,
   * drop + re-add every membership so the switch/AP sees a fresh IGMP report.
   */
  private syncMemberships(force: boolean): void {
    const sock = this.sock;
    if (!sock) return;
    const targets = this.targetInterfaces();
    const want = new Set(targets);

    for (const ip of [...this.joined]) {
      if (!want.has(ip) || force) {
        try {
          if (ip === "default") sock.dropMembership(this.group);
          else sock.dropMembership(this.group, ip);
        } catch {
          /* adapter may already be gone */
        }
        this.joined.delete(ip);
      }
    }

    let firstError: Error | null = null;
    for (const ip of targets) {
      if (this.joined.has(ip)) continue;
      try {
        sock.addMembership(this.group, ip);
        this.joined.add(ip);
      } catch (e) {
        firstError ??= e as Error;
      }
    }

    // nothing usable (no network at all): let the OS pick, like before
    if (!this.joined.size) {
      try {
        sock.addMembership(this.group);
        this.joined.add("default");
      } catch (e) {
        firstError ??= e as Error;
      }
    }

    if (this.joined.size === 1 && !this.joined.has("default")) {
      try { sock.setMulticastInterface([...this.joined][0]); } catch { /* best-effort */ }
    }
    this.lastError = this.joined.size ? null : firstError?.message ?? "no interface joined";
    this.ifaceKey = interfaceKey();
  }

  private tickWatchdog(): void {
    if (!this.sock) return;
    const now = performance.now();
    const ifacesChanged = interfaceKey() !== this.ifaceKey;
    const silent = this.lastPacket === 0 || now - this.lastPacket > SILENT_REJOIN_MS;
    const dueRejoin = silent && now - this.lastRejoin > SILENT_REJOIN_MS;
    if (!ifacesChanged && !dueRejoin) return;
    this.lastRejoin = now;
    try {
      this.syncMemberships(true);
      this.rejoins++;
      if (ifacesChanged) {
        console.log(`multicast ${this.group}:${this.port} re-joined on [${[...this.joined].join(", ")}] (interfaces changed)`);
      }
    } catch (e) {
      this.lastError = (e as Error).message;
    }
  }

  /** Drop + re-add every membership right now (manual "rescan"). */
  rejoinNow(): void {
    if (!this.sock) return;
    this.lastRejoin = performance.now();
    this.syncMemberships(true);
    this.rejoins++;
  }

  status(): ReceiverStatus {
    return {
      group: this.group,
      port: this.port,
      mode: this.interfaceIp ? "explicit" : "auto",
      requestedIp: this.interfaceIp || null,
      joined: [...this.joined],
      packets: this.packets,
      ageMs: this.lastPacket ? Math.round(performance.now() - this.lastPacket) : null,
      rejoins: this.rejoins,
      lastError: this.lastError,
    };
  }

  close(): void {
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }
    if (this.sock) {
      try { this.sock.close(); } catch { /* ignore */ }
      this.sock = null;
    }
    this.joined.clear();
  }
}

function interfaceKey(): string {
  return listNetworkInterfaces().map((i) => `${i.name}=${i.address}`).join(",");
}
