/**
 * proto.ts
 * Loads the SSLMessage.proto schema and exposes the message types the app uses.
 * keepCase=true keeps the original field names (d_speed_m1, c_speed_m1, ...)
 * exactly as defined in the .proto, matching the Python generated code.
 */

import fs from "node:fs";
import path from "node:path";
import protobuf from "protobufjs";
import { PROTO_DIR } from "../config/paths";

const PROTO_PATH = path.join(PROTO_DIR, "SSLMessage.proto");

function loadRoot(): protobuf.Root {
  const source = fs.readFileSync(PROTO_PATH, "utf8");
  const { root } = protobuf.parse(source, { keepCase: true });
  return root;
}

export function loadFeedbackType(): protobuf.Type {
  return loadRoot().lookupType("ssl.Feedback");
}

/**
 * WrapperMessage envelope used for outbound control packets:
 *   WrapperMessage{ command: CommandList{ speed: [Speed{id,vx,vy,w,...}] } }
 * Sent to the raspberry pi on the unification multicast (see ssl-embedded's
 * python/scripts/test.py — this mirrors that wire format exactly).
 */
export function loadWrapperMessageType(): protobuf.Type {
  return loadRoot().lookupType("ssl.WrapperMessage");
}
