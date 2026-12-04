// Files that hold personal data (backups, import reports, spreadsheets) must never be in the repository.
import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Whether `path`, a real path, is the repository or inside it. */
export const insideRepo = async (path: string): Promise<boolean> => {
  const rel = relative(await realpath(ROOT), path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
};

/** The real path of a new file at `out` (its folder's real path plus its name), or why it is refused. */
export const outsideRepo = async (out: string, what: string): Promise<{ path: string } | { refused: string }> => {
  let path: string;
  try {
    path = resolve(await realpath(dirname(resolve(out))), basename(out));
  } catch {
    return { refused: `The folder for ${out} does not exist.` };
  }
  return (await insideRepo(path)) ? { refused: `Refusing to write ${path}: it is inside the repository. Write ${what} outside it.` } : { path };
};
