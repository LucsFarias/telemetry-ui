/**
 * collector.ts
 * Shared backend pipeline: multicast receiver -> protobuf parse -> alerts ->
 * registry. Both the console monitor and the HTTP/SSE server use this so the
 * wiring lives in exactly one place.
 */

import { loadFeedbackType } from "./proto";
import { parseFeedback } from "./parser";
import { evaluateAlerts } from "./alerts";
import { MulticastReceiver } from "./receiver";
import { RobotRegistry, type RobotView } from "./registry";

export interface Summary {
  packets: number;
  errors: number;
  robots: number;
  online: number;
}

export class Collector {
  private readonly registry = new RobotRegistry();
  private readonly receiver = new MulticastReceiver();
  private readonly Feedback = loadFeedbackType();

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
  }

  stop(): void {
    this.receiver.close();
  }

  view(): RobotView[] {
    return this.registry.view();
  }

  summary(): Summary {
    const views = this.registry.view();
    return {
      packets: this.packets,
      errors: this.errors,
      robots: views.length,
      online: views.filter((v) => v.online).length,
    };
  }

  get interface(): string {
    return this.localIp;
  }
}
