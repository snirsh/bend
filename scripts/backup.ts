// Writes the whole database to one JSON file: the app's BackupV1 sessions plus every table's rows.
// Usage: bun scripts/backup.ts --out <file>   (connects to BEND_BACKUP_DATABASE_URL, else DATABASE_URL)
import { randomBytes } from "node:crypto";
import { link, lstat, open, realpath, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { toBackup, type BackupV1 } from "../src/app/backup.ts";
import type { LoggedSession } from "../src/engine/types.ts";
import { neonDb, type Db, type Row } from "../server/db.ts";

/** Every table in the schema, with the columns that order its rows in the dump. */
const ORDER = {
  exercises: "created_at, id",
  plan_revisions: "created_at, id",
  sessions: "seq",
  session_sets: "created_at, id",
  checkins: "created_at, id",
  session_notes: "created_at, id",
  trainer_questions: "created_at, id",
  trainer_answers: "created_at, id",
  profile_facts: "created_at, id",
  passkey_credentials: "created_at, credential_id",
  passkey_counter_events: "at, id",
  passkey_revocations: "at, id",
  passkey_challenge_uses: "at, challenge",
  audit_log: "at, id",
} as const;

export type Table = keyof typeof ORDER;
export const TABLES = Object.keys(ORDER) as readonly Table[];

export type Backup = BackupV1 & { readonly tables: Readonly<Record<Table, readonly Row[]>> };

const tableQuery = (table: Table) => ({
  text: `select coalesce(jsonb_agg(to_jsonb(t) order by ${ORDER[table]}), '[]') as rows from ${table} t`,
});

// Only sessions that are valid LoggedSessions go in the BackupV1 part, so the app's import accepts the file.
// Spreadsheet history (no RIR, sets not done, labels that are not letters) stays in `tables` only.
// json keeps key order, so the sessions read like the app's own export.
const SESSIONS = {
  text: `
    select coalesce(json_agg(
      json_build_object('date', s.date::text, 'letter', s.letter, 'exercises', x.exercises, 'tags', s.tags)
      order by s.date, s.seq
    ), '[]') as sessions
    from sessions s
    cross join lateral (
      select json_agg(json_build_object('exerciseId', e.exercise_id, 'sets', e.sets) order by e.exercise_order) as exercises
      from (
        select exercise_order, exercise_id,
          json_agg(json_build_object('weight', weight::float8, 'reps', reps, 'rir', rir) order by set_no) as sets
        from session_sets
        where session_id = s.id
        group by exercise_order, exercise_id
      ) e
    ) x
    where s.source <> 'import_xlsx'
      and x.exercises is not null
      and not exists (
        select 1 from session_sets
        where session_id = s.id and (exercise_id is null or weight is null or reps is null or rir is null or not done)
      )`,
};

export const backup = async (db: Db, exportedAt: string): Promise<Backup> => {
  const results = await db.readOnlySnapshot([...TABLES.map(tableQuery), SESSIONS]);
  const tables = Object.fromEntries(TABLES.map((t, i) => [t, results[i]![0]!.rows])) as Record<Table, Row[]>;
  const sessions = results[TABLES.length]![0]!.sessions as LoggedSession[];
  return { ...toBackup(sessions, exportedAt), tables };
};

const USAGE = "Usage: bun scripts/backup.ts --out <file>";
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The real path of `out`, or why it is refused. Backups hold personal data, so none may land in the repo. */
const outsideRepo = async (out: string): Promise<{ path: string } | { refused: string }> => {
  let path: string;
  try {
    path = resolve(await realpath(dirname(resolve(out))), basename(out));
  } catch {
    return { refused: `The folder for ${out} does not exist.` };
  }
  const rel = relative(await realpath(ROOT), path);
  const inside = !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
  return inside ? { refused: `Refusing to write ${path}: it is inside the repository. Write backups outside it.` } : { path };
};

const refuse = (message: string): number => {
  console.error(message);
  return 2;
};

const main = async (args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> => {
  let out: string | undefined;
  try {
    out = parseArgs({ args: [...args], options: { out: { type: "string" } } }).values.out;
  } catch {
    // An unknown flag gets the usage line below.
  }
  if (!out) return refuse(USAGE);
  const url = env.BEND_BACKUP_DATABASE_URL || env.DATABASE_URL;
  if (!url) return refuse("Set BEND_BACKUP_DATABASE_URL (or DATABASE_URL) to the database to back up.");
  const target = await outsideRepo(out);
  if ("refused" in target) return refuse(target.refused);

  const existing = `Refusing to overwrite ${target.path}: it already exists.`;
  if (await lstat(target.path).catch(() => null)) return refuse(existing);
  // The backup is written beside --out and gets its name only once complete, so a file at --out is always a whole
  // backup; a killed run leaves only the .partial- file. wx: the name is this run's alone. 0600: personal data.
  const partial = `${target.path}.partial-${randomBytes(4).toString("hex")}`;
  const file = await open(partial, "wx", 0o600);
  let result: Backup;
  let placed: boolean;
  try {
    result = await backup(neonDb(url), new Date().toISOString());
    await file.writeFile(`${JSON.stringify(result, null, 2)}\n`);
    await file.sync();
    // Unlike rename, link fails rather than replace a file that appeared at --out while the backup ran.
    placed = await link(partial, target.path).then(
      () => true,
      (e: NodeJS.ErrnoException) => {
        if (e.code === "EEXIST") return false;
        throw e;
      },
    );
  } finally {
    await file.close();
    // Once linked, --out holds the backup and this is only a second name for it.
    await rm(partial, { force: true });
  }
  if (!placed) return refuse(existing);
  // The new name and the removed one live in the folder, not the file, so only syncing the folder keeps them
  // through a crash.
  const folder = await open(dirname(target.path), "r");
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
  console.log(`Wrote ${result.sessions.length} app sessions and ${TABLES.length} tables to ${target.path}`);
  return 0;
};

if (import.meta.main) process.exitCode = await main(process.argv.slice(2), process.env);
