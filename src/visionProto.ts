/**
 * visionProto.ts
 * Loads the SSL-Vision protobuf schema (SSL_WrapperPacket, which contains an
 * SSL_DetectionFrame + SSL_GeometryData). The .proto files live under
 * proto/vision/ and are the standard SSL protocol definitions, vendored from
 * RoboCup-SSL/ssl-vision-client so telemetry-ui stays self-contained (no runtime
 * dependency on that project).
 *
 * keepCase=true keeps the proto field names (robots_blue, field_length, ...).
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import protobuf from "protobufjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PROTO_DIR = path.resolve(here, "../proto");

export function loadVisionWrapperType(): protobuf.Type {
  const root = new protobuf.Root();
  // imports are written relative to the proto/ include root (e.g.
  // "vision/ssl_vision_detection.proto"), so resolve every target against it.
  root.resolvePath = (_origin, target) => path.resolve(PROTO_DIR, target);
  root.loadSync("vision/ssl_vision_wrapper.proto", { keepCase: true });
  root.resolveAll();
  return root.lookupType("SSL_WrapperPacket");
}
