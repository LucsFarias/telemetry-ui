/**
 * collector.ts
 * Shared backend pipeline: multicast receiver -> protobuf parse -> alerts ->
 * registry. Both the console monitor and the HTTP/SSE server use this so the
 * wiring lives in exactly one place.
 */

import { loadFeedbackType } from "./proto";
import { loadVisionWrapperType } from "./visionProto";
import { parseFeedback } from "./parser";
import { evaluateAlerts } from "./alerts";
import { MulticastReceiver } from "./receiver";
import { RobotRegistry, type RobotView } from "./registry";
import { FieldRegistry, type FieldSnapshot } from "./field";
import { VISION_GROUP, VISION_PORT } from "./config";

export interface Summary {
  packets: number;
  errors: number;
  robots: number;
  online: number;
  visionPackets: number;
  visionOnline: boolean;
}

export class Collector {
  private readonly registry = new RobotRegistry();
  private readonly receiver = new MulticastReceiver();
  private readonly Feedback = loadFeedbackType();

  private readonly field = new FieldRegistry();
  private readonly visionReceiver = new MulticastReceiver(VISION_GROUP, VISION_PORT);
  private readonly VisionWrapper = loadVisionWrapperType();

  private packets = 0;
  private errors = 0;
  private localIp = "";

  async start(): Promise<void> {
    this.localIp = await this.receiver.open((data) => {
      try {
        const snapshot = parseFeedback(this.Feedback, data);
        this.registry.ingest(snapshot, evaluateAlerts(snapshot));
        this.packets++;
      } catch {
        this.errors++;
      }
    });

    // SSL-Vision field positions (best-effort — absence just means no field view)
    try {
      await this.visionReceiver.open((data) => {
        try {
          const msg = this.VisionWrapper.decode(data);
          const pkt = this.VisionWrapper.toObject(msg, { defaults: true });
          this.field.ingest(pkt);
        } catch {
          /* ignore malformed vision packets */
        }
      });
    } catch (e) {
      console.warn("vision receiver unavailable (field view disabled):", (e as Error).message);
    }
  }

  stop(): void {
    this.receiver.close();
    this.visionReceiver.close();
  }

  view(): RobotView[] {
    return this.registry.view();
  }

  fieldView(): FieldSnapshot {
    return this.field.view();
  }

  summary(): Summary {
    const views = this.registry.view();
    const field = this.field.view();
    return {
      packets: this.packets,
      errors: this.errors,
      robots: views.length,
      online: views.filter((v) => v.online).length,
      visionPackets: this.field.packetCount,
      visionOnline: field.online,
    };
  }

  get interface(): string {
    return this.localIp;
  }
}
