/**
 * proto.ts
 * Loads the SSLMessage.proto schema and exposes the `Feedback` message type.
 * keepCase=true keeps the original field names (d_speed_m1, c_speed_m1, ...)
 * exactly as defined in the .proto, matching the Python generated code.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import protobuf from "protobufjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(here, "../proto/SSLMessage.proto");

export function loadFeedbackType(): protobuf.Type {
  const source = fs.readFileSync(PROTO_PATH, "utf8");
  const { root } = protobuf.parse(source, { keepCase: true });
  return root.lookupType("ssl.Feedback");
}
