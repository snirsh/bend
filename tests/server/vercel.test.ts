import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

// @vercel/node compiles each file on its own with the root tsconfig.json and keeps the import specifiers that
// compile emits, so a `.ts` specifier left in the output crashes the deployed function on its first import.
const { config } = ts.readConfigFile(join(ROOT, "tsconfig.json"), ts.sys.readFile);
const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, ROOT);

/** `entry` and every file it reaches through relative imports, relative to the repo root. */
const reachable = (entry: string): string[] => {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const { fileName } of ts.preProcessFile(readFileSync(join(ROOT, file), "utf8"), true, true).importedFiles) {
      if (fileName.startsWith(".")) visit(relative(ROOT, resolve(ROOT, dirname(file), fileName)));
    }
  };
  visit(entry);
  return [...seen].sort();
};

/** Serves the compiled handler on the first free port of ours and prints what /api/health and /api/me answer. */
const SERVE = `
import { createServer } from "node:http";
import handler from "./api/index.js";

const server = createServer((req, res) => handler(req, res));
const listen = (port) => new Promise((ok, fail) => server.once("error", fail).listen(port, "127.0.0.1", () => ok(port)));
let port;
for (let candidate = 47420; candidate <= 47429 && port === undefined; candidate++) port = await listen(candidate).catch(() => undefined);
const get = async (path) => {
  const response = await fetch(\`http://127.0.0.1:\${port}\${path}\`);
  return { status: response.status, body: await response.json() };
};
console.log(JSON.stringify([await get("/api/health"), await get("/api/me")]));
server.close();
`;

// Inside the repo's node_modules, so the compiled files resolve @neondatabase/serverless and friends as Vercel's bundle does.
mkdirSync(join(ROOT, "node_modules/.cache"), { recursive: true });
const out = mkdtempSync(join(ROOT, "node_modules/.cache/bend-vercel-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

test("the API handler compiles file by file, as Vercel builds it, and runs under node with no env", () => {
  const files = reachable("api/index.ts");
  expect(files).toContain("server/app.ts");
  for (const file of files) {
    const target = join(out, file.replace(/\.ts$/, ".js"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, ts.transpileModule(readFileSync(join(ROOT, file), "utf8"), { compilerOptions: options, fileName: file }).outputText);
  }
  writeFileSync(join(out, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(out, "serve.mjs"), SERVE);

  // The binary itself: a version-manager shim on PATH would need the env this run withholds.
  const node = Bun.spawnSync({ cmd: ["node", "-p", "process.execPath"] })
    .stdout.toString()
    .trim();
  const run = Bun.spawnSync({ cmd: [node, "serve.mjs"], cwd: out, env: {} });
  expect({ code: run.exitCode, stderr: run.stderr.toString() }).toEqual({ code: 0, stderr: "" });
  expect(JSON.parse(run.stdout.toString())).toEqual([
    { status: 200, body: { db: "unprovisioned" } },
    { status: 503, body: { error: "not provisioned" } },
  ]);
});

// The database is Neon in AWS eu-central-1 (Frankfurt); a function elsewhere pays a long round trip per query.
test("the API function runs in Frankfurt, next to the database", () => {
  expect(JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8")).regions).toEqual(["fra1"]);
});
