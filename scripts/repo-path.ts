// Files that hold personal data (backups, import reports, spreadsheets) must never be in the repository.
import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Whether `path` is one of `roots` or inside one. */
export const insideAny = (path: string, roots: readonly string[]): boolean =>
  roots.some((root) => {
    const rel = relative(root, path);
    return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
  });

/**
 * The real path of every checkout of this repository, this one and each linked worktree, since a file in any of them
 * can be committed. This checkout is always one of them, whatever git says.
 */
export const repoRoots = async (root = ROOT): Promise<string[]> => {
  let listed: string[] = [];
  try {
    // An inherited GIT_DIR or GIT_WORK_TREE would make git describe another repository.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    // -z ends each field with NUL, so a worktree path holding a newline is read whole.
    const git = Bun.spawnSync({ cmd: ["git", "-C", root, "worktree", "list", "--porcelain", "-z"], env, stderr: "ignore" });
    const fields = git.success ? git.stdout.toString().split("\0") : [];
    listed = fields.flatMap((field) => (field.startsWith("worktree ") ? [field.slice("worktree ".length)] : []));
  } catch {
    // No git: this checkout alone.
  }
  return Promise.all([root, ...listed].map((path) => realpath(path).catch(() => resolve(path))));
};

/** Whether `path`, a real path, is in a checkout of this repository. */
export const insideRepo = async (path: string): Promise<boolean> => insideAny(path, await repoRoots());

/** The real path of a new file at `out` (its folder's real path plus its name), or null when its folder does not exist. */
export const newFilePath = (out: string): Promise<string | null> =>
  realpath(dirname(resolve(out))).then(
    (folder) => resolve(folder, basename(out)),
    () => null,
  );

/** The real path of a new file at `out`, or why it is refused. */
export const outsideRepo = async (out: string, what: string): Promise<{ path: string } | { refused: string }> => {
  const path = await newFilePath(out);
  if (path === null) return { refused: `The folder for ${out} does not exist.` };
  return (await insideRepo(path)) ? { refused: `Refusing to write ${path}: it is inside the repository. Write ${what} outside it.` } : { path };
};
