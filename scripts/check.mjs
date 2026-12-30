import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));

for (const file of [
  "dist/options.html",
  "dist/options.css",
  "dist/options.js",
  "dist/vendor/pdf.worker.mjs",
  "src/background.js",
  "src/job-sites.js",
  "src/openrouter.js",
  "src/resumes.js",
  "assets/fonts/Inter-LICENSE.txt",
  "dist/content.js"
]) {
  const result = await stat(join(root.pathname, file));
  if (!result.isFile() || result.size === 0) {
    throw new Error(`Missing or empty build artifact: ${file}`);
  }
}

if (manifest.background?.type !== "module") throw new Error("Module service worker required for OpenRouter imports.");
if (!manifest.host_permissions?.includes("https://openrouter.ai/*")) throw new Error("OpenRouter permission missing.");

if (manifest.manifest_version !== 3) throw new Error("Manifest V3 is required.");
if (manifest.version !== "1.3.0") throw new Error("Release version must be 1.3.0.");
if (!manifest.host_permissions?.includes("<all_urls>")) throw new Error("All-URL host permission missing.");
if (!manifest.content_scripts?.[0]?.matches?.includes("<all_urls>")) throw new Error("Career pages on every website must be injectable.");
for (const host of [
  "*://*.linkedin.com/*",
  "*://*.indeed.com/*",
  "*://*.glassdoor.com/*",
  "*://*.naukri.com/*",
  "*://*.monster.com/*",
  "*://*.ziprecruiter.com/*",
  "*://*.wellfound.com/*",
  "*://*.workday.com/*",
  "*://*.myworkdayjobs.com/*",
  "*://*.greenhouse.io/*",
  "*://*.lever.co/*",
  "*://*.smartrecruiters.com/*"
]) {
  if (!manifest.host_permissions?.includes(host)) throw new Error(`Previously configured host permission missing: ${host}`);
  if (!manifest.content_scripts[0].matches.includes(host)) throw new Error(`Previously configured content script match missing: ${host}`);
}
if (!manifest.content_scripts?.length) throw new Error("No content script configured.");
if (!manifest.options_page) throw new Error("No options page configured.");
if (!manifest.action || manifest.action.default_popup) throw new Error("A toolbar action without a popup is required to restore the panel and open settings.");

for (const [surface, icons, sizes] of [
  ["extension", manifest.icons, [16, 32, 48, 128]],
  ["toolbar", manifest.action.default_icon, [16, 32, 48]]
]) {
  for (const size of sizes) {
    const path = icons?.[size];
    if (!path) throw new Error(`Missing ${surface} icon at ${size}px.`);
    const png = await readFile(new URL(path, root));
    if (png.length < 24 || png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
        png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size) {
      throw new Error(`Expected ${size}x${size} PNG: ${path}`);
    }
  }
}

const optionsHtml = await readFile(new URL("dist/options.html", root), "utf8");
for (const match of optionsHtml.matchAll(/(?:href|src|srcset)="(\.\.\/assets\/[^" ]+)/g)) {
  await stat(new URL(match[1], new URL("dist/options.html", root)));
}
for (const path of ["assets/fonts/inter-latin.woff2", "assets/icons/icon-32.png", "assets/icons/icon-64.png"]) {
  await stat(new URL(path, root));
  if (!manifest.web_accessible_resources.some(entry => entry.resources.includes(path))) {
    throw new Error(`Overlay icon must be web accessible: ${path}`);
  }
}

if (manifest.content_scripts[0].js[0] !== "dist/content.js") throw new Error("Expected bundled content script");
new Function(await readFile(new URL("dist/content.js", root), "utf8"));

console.log("Extension structure verified.");
