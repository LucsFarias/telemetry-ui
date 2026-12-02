/**
 * gcProto.ts
 * Loads the SSL Game-Controller referee protobuf schema (`Referee` — a single
 * message per UDP packet on the GC multicast). The .proto files live under
 * proto/gc/ and are the standard SSL protocol definitions, vendored so the app
 * has no runtime dependency on ssl-game-controller or ssl-vision-client.
 *
 * keepCase=true keeps the wire names (stage_time_left, packet_timestamp, ...).
 */

import path from "node:path";
import protobuf from "protobufjs";
import { PROTO_DIR } from "../config/paths";

export function loadRefereeType(): protobuf.Type {
  const root = new protobuf.Root();
  root.resolvePath = (_origin, target) => path.resolve(PROTO_DIR, target);
  root.loadSync("gc/ssl_gc_referee_message.proto", { keepCase: true });
  root.resolveAll();
  return root.lookupType("Referee");
}
