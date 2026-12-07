import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

/** Writes dist/sw.js with every built file in its precache list and a version from their contents. */
const precache = (): Plugin => {
  let outDir = "dist";
  return {
    name: "bend-precache",
    apply: "build",
    configResolved: (config) => {
      outDir = config.build.outDir;
    },
    closeBundle: () => {
      const paths = files(outDir)
        .map((p) => relative(outDir, p).split(sep).join("/"))
        .filter((p) => p !== "sw.js")
        .sort();
      const hash = createHash("sha256");
      for (const p of paths) hash.update(p).update(readFileSync(join(outDir, p)));
      const assets = ["/", ...paths.map((p) => `/${p}`)];
      const template = readFileSync("src/sw/sw.js", "utf8");
      const sw = template.replace("__VERSION__", hash.digest("hex").slice(0, 12)).replace("__ASSETS__", JSON.stringify(assets));
      writeFileSync(join(outDir, "sw.js"), sw);
    },
  };
};

type VercelHeaders = { readonly headers: readonly { readonly source: string; readonly headers: readonly { readonly key: string; readonly value: string }[] }[] };

/** vercel.json's site-wide headers, so `vite preview` (and the e2e and axe suite on it) runs under the production CSP. */
const productionHeaders = (): Record<string, string> => {
  const { headers } = JSON.parse(readFileSync("vercel.json", "utf8")) as VercelHeaders;
  return Object.fromEntries(headers.filter((rule) => rule.source === "/(.*)").flatMap((rule) => rule.headers.map(({ key, value }) => [key, value])));
};

/** Preact compat stands in for React. See decisions: UI SDK passes the whole e2e and axe suite on it. */
const preact = [
  { find: /^react-dom\/client$/, replacement: "preact/compat/client" },
  { find: /^react-dom$/, replacement: "preact/compat" },
  { find: /^react\/jsx-(dev-)?runtime$/, replacement: "preact/jsx-runtime" },
  { find: /^react$/, replacement: "preact/compat" },
];

/** Every move file's id, so the app knows which moves have a loop before it loads the loop's chunk, which holds their data. */
const moveIds = readdirSync("src/moves")
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.slice(0, -".json".length));

export default defineConfig({
  plugins: [react(), precache()],
  define: { __MOVES__: JSON.stringify(moveIds) },
  resolve: { alias: preact },
  build: { target: "es2022", assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  preview: { port: Number(process.env.PORT ?? 47310), strictPort: true, headers: productionHeaders() },
  server: { port: Number(process.env.DEV_PORT ?? 47311), strictPort: true },
});
