// Bundle the worker (incl. workspace TS packages) into one ESM file for the VPS,
// plus the page renderer for "Fill from website" (its own service).
import { build } from "esbuild";

const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  external: ["pg-native"],
  // CJS deps (pg) call require(); give the ESM bundle one.
  banner: { js: 'import { createRequire } from "module"; const require = createRequire(import.meta.url);' },
  sourcemap: true,
  logLevel: "info",
};

await build({ ...common, entryPoints: ["src/index.ts"], outfile: "dist/worker.mjs" });
await build({ ...common, entryPoints: ["src/render/server.ts"], outfile: "dist/render.mjs" });
