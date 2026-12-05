import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// bend is append-only. The triggers in db/migrations/0001_init.sql enforce it in the database; this scan keeps
// code from even asking, so a missing trigger or grant can never be the only thing between the app and an UPDATE.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const FOLDERS = ["api", "server", "scripts", "src"];
// The client's IndexedDB cache of the in-progress workout, not database SQL: it deletes its own key when a workout ends.
const EXCLUDED = new Set(["src/app/storage.ts"]);

const OBJECTS =
  "table|view|materialized|index|schema|function|procedure|trigger|role|user|sequence|type|domain|database|policy|extension|rule|owned|default|column|constraint|system";
const MUTATION = new RegExp(
  [
    String.raw`\bupdate\s+(?:only\s+)?[\w."]+(?:\s+(?:as\s+)?\w+)?\s+set\b`,
    String.raw`\bdelete\s+from\b`,
    String.raw`\btruncate\s+(?:table\s+)?(?:only\s+)?[\w."]+`,
    String.raw`\b(?:drop|alter)\s+(?:${OBJECTS})\b`,
    String.raw`\bmerge\s+into\b`,
    String.raw`\bon\s+conflict\b[^;]*?\bdo\s+update\b`,
  ].join("|"),
  "i",
);

test.each([
  "UPDATE sessions SET letter = 'B'",
  "update  public.sessions\n  set letter = $1 where id = $2",
  'UPDATE ONLY "sessions" s SET letter = $1',
  "DELETE FROM sessions WHERE true",
  "delete\n  from session_sets",
  "TRUNCATE sessions",
  "truncate table only audit_log cascade",
  "DROP TABLE sessions",
  "drop trigger sessions_append_only on sessions",
  "ALTER TABLE sessions DISABLE TRIGGER ALL",
  "alter role bend_app superuser",
  "MERGE INTO sessions USING incoming ON sessions.client_key = incoming.client_key",
  "INSERT INTO sessions (client_key) VALUES ($1) ON CONFLICT (client_key_sha256) DO UPDATE SET letter = excluded.letter",
  "insert into sessions (client_key) values ($1)\n  on conflict on constraint sessions_client_key_sha256_key\n  do update set letter = $2",
])("the scanner flags %p", (sql) => {
  expect(sql).toMatch(MUTATION);
});

test.each([
  "updates the cache",
  "// Import never replaces: it appends every incoming session",
  "const { merged, added } = mergeHistory(existing, incoming);",
  "INSERT INTO sessions (client_key) VALUES ($1) ON CONFLICT (client_key_sha256) DO NOTHING",
  "insert into sessions (source, source_ref) values ($1, $2) on conflict (source, source_ref) do nothing; update(state);",
  "select id from sessions for update",
  "tx.objectStore(STATE).delete(IN_PROGRESS)",
  "truncates long labels",
  "drop the last set",
  "the trainer may alter the plan",
])("the scanner passes %p", (text) => {
  expect(text).not.toMatch(MUTATION);
});

test("no source file in api/, server/, scripts/ or src/ updates, deletes or alters the database", () => {
  const files = FOLDERS.flatMap((folder) => readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" }).map((name) => join(folder, name)));
  const scanned = files.filter((f) => /\.(?:ts|tsx|js|mjs)$/.test(f) && !EXCLUDED.has(f));
  expect(scanned).toEqual(
    expect.arrayContaining([
      "server/db.ts",
      "scripts/backup.ts",
      "scripts/import-xlsx.ts",
      "server/trainer.ts",
      "server/progress.ts",
      "scripts/trainer.ts",
      "scripts/routine.ts",
      "scripts/routine-core.ts",
      "src/plan/revision.ts",
    ]),
  );
  expect(scanned.filter((f) => MUTATION.test(readFileSync(join(ROOT, f), "utf8")))).toEqual([]);
});

/** The privileges a GRANT statement gives, or null when it is not a `grant <privileges> on ...` statement. */
const privileges = (statement: string): string[] | null => {
  const match = /^grant\s+([\w\s,]+?)\s+on\s/i.exec(statement);
  return match ? match[1]!.split(",").map((p) => p.trim().toLowerCase().replace(/\s+/g, " ")) : null;
};

test.each([
  ["grant select on all tables in schema public to bend_app", ["select"]],
  ["grant insert on sessions, session_sets to bend_app", ["insert"]],
  ["GRANT SELECT, UPDATE ON sessions TO bend_app", ["select", "update"]],
  ["grant all privileges on sessions to bend_app", ["all privileges"]],
  ["grant bend_group to bend_app", null],
])("privileges(%p) is %p", (statement, expected) => {
  expect(privileges(statement)).toEqual(expected);
});

test("db/grants.sql grants only SELECT, INSERT and USAGE: no UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER or role", () => {
  const sql = readFileSync(join(ROOT, "db/grants.sql"), "utf8").replace(/--.*$/gm, "");
  const granted = sql
    .split(";")
    .map((s) => s.trim())
    .filter((s) => /^grant\b/i.test(s))
    .map(privileges);
  expect(granted.length).toBeGreaterThan(0);
  expect(granted).not.toContain(null);
  expect([...new Set(granted.flat())].sort()).toEqual(["insert", "select", "usage"]);
});
