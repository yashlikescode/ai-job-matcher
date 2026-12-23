import { build } from "esbuild";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "vendor"), { recursive: true });

await build({
  entryPoints: [join(root, "src/options.js"), join(root, "src/content.js")],
  outdir: dist,
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome110"],
  minify: true,
  sourcemap: false,
  loader: { ".wasm": "file" }
});

await copyFile(join(root, "src/options.html"), join(dist, "options.html"));
await copyFile(join(root, "src/options.css"), join(dist, "options.css"));
await copyFile(
  join(root, "node_modules/pdfjs-dist/build/pdf.worker.mjs"),
  join(dist, "vendor/pdf.worker.mjs")
);
