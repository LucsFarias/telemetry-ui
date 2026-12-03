// Bundles backend/ into one file, build/server.mjs (Docker and the desktop app run it).
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));

await build({
  entryPoints: ["backend/api/server.ts"],
  outfile: "build/server.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  define: { __APP_VERSION__: JSON.stringify(version) },
  // protobufjs looks up `require` at run time to reach "fs"; ESM has none.
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
});
