// Fails when the production build breaks the byte caps in docs/perf-budget.md.
// Usage: bun run build && bun run size
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const DIST = "dist";
const KB = 1024;
const CAPS = { js: 90.5 * KB, lazyJs: 18 * KB, scene: 146 * KB, css: 8 * KB, fonts: 60 * KB, sw: 3 * KB };

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

const gzip = (path: string) => gzipSync(readFileSync(path), { level: 9 }).length;
const all = files(DIST);
const html = readFileSync(join(DIST, "index.html"), "utf8");
// Initial JS: every script and modulepreload the HTML references.
const initialJs = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => join(DIST, m[1]!));
// Only the dedicated scene entry gets the WebGL allowance. Move data counts against ordinary lazy JS.
const lazyJs = all.filter((p) => p.endsWith(".js") && p.startsWith(join(DIST, "assets")) && !initialJs.includes(p));
const scene = lazyJs.filter((p) => /\/figurine3d-[\w-]+\.js$/.test(p));
if (scene.length !== 1) throw new Error("Expected one lazy figurine3d chunk");
if (!readFileSync(join(DIST, "sw.js"), "utf8").includes(scene[0]!.slice(DIST.length))) throw new Error("3D chunk missing from precache");
const css = all.filter((p) => p.endsWith(".css"));
const fonts = all.filter((p) => p.endsWith(".woff2"));

const rows = [
  { name: "initial JS (gzip)", bytes: initialJs.reduce((n, p) => n + gzip(p), 0), cap: CAPS.js },
  { name: "lazy non-3D JS (gzip)", bytes: lazyJs.filter((p) => !scene.includes(p)).reduce((n, p) => n + gzip(p), 0), cap: CAPS.lazyJs },
  { name: "lazy 3D JS (gzip)", bytes: gzip(scene[0]!), cap: CAPS.scene },
  { name: "CSS (gzip)", bytes: css.reduce((n, p) => n + gzip(p), 0), cap: CAPS.css },
  { name: "fonts (woff2)", bytes: fonts.reduce((n, p) => n + statSync(p).size, 0), cap: CAPS.fonts },
  { name: "service worker (gzip)", bytes: gzip(join(DIST, "sw.js")), cap: CAPS.sw },
];

if (initialJs.length === 0) throw new Error("No initial JS found in dist/index.html; did the build run?");
let failed = false;
for (const { name, bytes, cap } of rows) {
  const over = bytes > cap;
  failed ||= over;
  console.log(`${over ? "FAIL" : "ok  "} ${name.padEnd(22)} ${(bytes / KB).toFixed(1).padStart(6)} KB / ${cap / KB} KB (${bytes} bytes)`);
}

// Production builds must not ship the dev fixture (cues, chip, or plan labels).
const FIXTURE = [
  "dev fixture",
  "Feet under the bar. Sit between the heels.",
  "Chest tall. Pull the elbows past the body.",
  "Shoulder blades pinned. Bar to the lower chest.",
];
const bundled = all.filter((p) => /\.(js|css|html|json|map)$/.test(p)).map((path) => ({ path, text: readFileSync(path, "utf8") }));
for (const needle of FIXTURE) {
  const hits = bundled.filter((f) => f.text.includes(needle)).map((f) => f.path);
  if (hits.length > 0) {
    failed = true;
    console.log(`FAIL fixture ${JSON.stringify(needle)} in ${hits.join(", ")}`);
  } else {
    console.log(`ok   no fixture ${JSON.stringify(needle)}`);
  }
}

if (failed) process.exit(1);
