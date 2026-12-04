import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { insideAny, insideRepo, newFilePath, repoRoots } from "../../scripts/repo-path.ts";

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

/** A throwaway repository at `dir`/main with a linked worktree at `linked`, both real paths. */
const repoWithWorktree = (dir: string, linkedName: string) => {
  const main = join(dir, "main");
  const linked = join(dir, linkedName);
  const git = (...args: string[]) => expect(Bun.spawnSync({ cmd: ["git", ...args], env: { PATH: process.env.PATH ?? "" }, stderr: "ignore" }).success).toBe(true);
  git("init", "-q", main);
  git("-C", main, "-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "synthetic");
  git("-C", main, "worktree", "add", "-q", "--detach", linked);
  return { main, linked };
};

test("an inherited GIT_DIR naming another repository hides neither this checkout nor its linked worktrees", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bend-git-dir-")));
  try {
    const { main, linked } = repoWithWorktree(dir, "linked");
    Bun.spawnSync({ cmd: ["git", "init", "-q", join(dir, "other")] });
    const script = `import { repoRoots } from ${JSON.stringify(join(ROOT, "scripts", "repo-path.ts"))}; console.log(JSON.stringify(await repoRoots(${JSON.stringify(main)})));`;
    const child = Bun.spawnSync({ cmd: [process.execPath, "-e", script], env: { PATH: process.env.PATH ?? "", GIT_DIR: join(dir, "other", ".git") } });
    expect(JSON.parse(child.stdout.toString())).toEqual(expect.arrayContaining([main, linked]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the roots include every linked worktree git lists, even one whose folder name holds a newline", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bend-worktrees-")));
  try {
    const { main, linked } = repoWithWorktree(dir, "linked\nworktree");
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

test("a new file's folder is resolved as written, so link/.. is the parent of where the link points", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bend-dotdot-")));
  try {
    mkdirSync(join(dir, "private", "exports"), { recursive: true });
    mkdirSync(join(dir, "downloads"));
    symlinkSync(join(dir, "private", "exports"), join(dir, "downloads", "history"));
    // Built by hand: join() would itself collapse the .. that this test is about.
    expect(await newFilePath(`${dir}/downloads/history/../report.json`)).toBe(join(dir, "private", "report.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
