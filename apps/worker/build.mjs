// Bundle the worker (incl. workspace TS packages) into one ESM file for the VPS.
import { build } from "esbuild";

await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outfile: "dist/worker.mjs",
  external: ["pg-native"],
  // CJS deps (pg) call require(); give the ESM bundle one.
  banner: { js: 'import { createRequire } from "module"; const require = createRequire(import.meta.url);' },
  sourcemap: true,
  logLevel: "info",
});
