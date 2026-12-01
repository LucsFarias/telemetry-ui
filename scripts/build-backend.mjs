// Bundles backend/ into one file, build/server.mjs (Docker and the desktop app run it).
import { build } from "esbuild";

await build({
  entryPoints: ["backend/http/server.ts"],
  outfile: "build/server.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  // protobufjs looks up `require` at run time to reach "fs"; ESM has none.
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
});
