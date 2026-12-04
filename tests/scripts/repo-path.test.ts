import { expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { insideAny, insideRepo, repoRoots } from "../../scripts/repo-path.ts";

const ROOT = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));

test.each([
  ["a root itself", "/synthetic/main", true],
  ["a file in a root", "/synthetic/main/report.json", true],
  ["a file in another worktree of the repository", "/synthetic/worktrees/two/db/report.json", true],
  ["a folder whose name starts with two dots", "/synthetic/main/..cache/report.json", true],
  ["a sibling whose name starts like a root", "/synthetic/main-copy/report.json", false],
  ["the folder above the roots", "/synthetic", false],
  ["a file outside every root", "/elsewhere/report.json", false],
])("insideAny: %s", (_label, path, inside) => {
  expect(insideAny(path, ["/synthetic/main", "/synthetic/worktrees/two"])).toBe(inside);
});

test("the roots git lists hold this checkout's real path, and a file in it is inside the repository", async () => {
  expect(await repoRoots()).toContain(ROOT);
  expect(await insideRepo(join(ROOT, "scripts", "report.json"))).toBe(true);
});

test("an inherited GIT_DIR naming another repository does not drop this checkout from the roots", () => {
  const other = mkdtempSync(join(tmpdir(), "bend-other-repo-"));
  try {
    Bun.spawnSync({ cmd: ["git", "init", "-q", other] });
    const script = `import { insideRepo } from ${JSON.stringify(join(ROOT, "scripts", "repo-path.ts"))}; console.log(await insideRepo(${JSON.stringify(join(ROOT, "scripts", "report.json"))}));`;
    const child = Bun.spawnSync({ cmd: [process.execPath, "-e", script], env: { PATH: process.env.PATH ?? "", GIT_DIR: join(other, ".git") } });
    expect(child.stdout.toString().trim()).toBe("true");
  } finally {
    rmSync(other, { recursive: true, force: true });
  }
});

test("the roots include every linked worktree git lists, even one whose folder name holds a newline", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bend-worktrees-")));
  try {
    const main = join(dir, "main");
    const linked = join(dir, "linked\nworktree");
    const git = (...args: string[]) => expect(Bun.spawnSync({ cmd: ["git", ...args], stderr: "ignore" }).success).toBe(true);
    git("init", "-q", main);
    git("-C", main, "-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "synthetic");
    git("-C", main, "worktree", "add", "-q", "--detach", linked);
    const roots = await repoRoots(main);
    expect(roots).toEqual(expect.arrayContaining([main, linked]));
    expect(insideAny(join(linked, "report.json"), roots ?? [])).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without git, no path can be shown to be outside the repository, so every one is refused", () => {
  const script = [
    `import { insideRepo, outsideRepo } from ${JSON.stringify(join(ROOT, "scripts", "repo-path.ts"))};`,
    `console.log(JSON.stringify([await insideRepo(${JSON.stringify(tmpdir())}), await outsideRepo(${JSON.stringify(join(tmpdir(), "backup.json"))}, "backups")]));`,
  ].join("\n");
  const child = Bun.spawnSync({ cmd: [process.execPath, "-e", script], env: { PATH: "/nonexistent" } });
  const [inside, outside] = JSON.parse(child.stdout.toString());
  expect(inside).toBeNull();
  expect(outside).toEqual({ refused: expect.stringContaining("git could not list this repository's worktrees") });
});

test("a folder git does not know as a checkout has no roots to compare against", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bend-not-a-repo-"));
  try {
    expect(await repoRoots(dir)).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
