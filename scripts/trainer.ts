// The trainer bot's only write tool. Every write is one INSERT as bend_trainer; db/migrations/0002_trainer_gate.sql
// decides whether it may activate a plan.
// Usage: bun scripts/trainer.ts <command> [flags]   (connects to BEND_TRAINER_DATABASE_URL; JSON from --file or stdin)
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { neonDb, type Db, type Row } from "../server/db.ts";
import { iso, trainerContext, uuid } from "../server/trainer.ts";
import { at, bad, date, integer, list, object, oneOf, ParseError, text, unstorableText } from "../src/engine/validate.ts";
import { parseProposal } from "../src/plan/revision.ts";
import { weekStart } from "../src/plan/week.ts";

export type Io = { readonly stdin: () => Promise<string>; readonly readFile: (path: string) => Promise<string> };
export type Deps = { readonly env: Readonly<Record<string, string | undefined>>; readonly db: (url: string) => Db; readonly now: () => Date };
/** Exit 0 prints `output` to stdout; 2 (usage or input) and 1 (database) print it to stderr. */
export type Outcome = { readonly code: 0 | 1 | 2; readonly output: unknown };

/** The tables bend_trainer may insert into (db/grants.sql), less the exercise catalog, which no command writes. */
type Table = "plan_revisions" | "session_notes" | "trainer_questions" | "profile_facts";
type Statement = { readonly text: string; readonly params: readonly unknown[] };
type Write = { readonly table: Table; readonly statement: Statement; readonly dryRun: unknown; readonly missing?: string };
/** What a parsed command does: one read-only snapshot, or one statement that inserts one row. */
type Action = { readonly read: (db: Db) => Promise<unknown> } | { readonly write: Write };
type Flags = Readonly<Record<string, string | undefined>>;

type Command = {
  /** Its own flags, each taking a value. */
  readonly flags: readonly string[];
  /** Whether it reads a JSON object from --file or stdin. */
  readonly json: boolean;
  /** Whether it writes, and so takes --dry-run. */
  readonly writes: boolean;
  /** Throws a ParseError on bad input. */
  readonly action: (flags: Flags, input: unknown, now: Date) => Action;
};

const RETURNING = `returning id::text as id, ${iso("created_at")} as "createdAt"`;
/** jsonb columns get their value as JSON text: both drivers would send a JS array as a Postgres array. */
const JSONB = new Set(["plan", "options", "value"]);

/**
 * Refuses JSON that jsonb would not store as given: JSON.stringify writes Infinity as null, and jsonb refuses U+0000
 * and lone surrogates.
 */
const storable = (v: unknown, path: string): void => {
  if (typeof v === "number" && !Number.isFinite(v)) bad(path, `must be a finite number, got ${v}`);
  if (typeof v === "string" && unstorableText(v)) bad(path, "has a character the database cannot store");
  if (typeof v !== "object" || v === null) return;
  for (const [key, item] of Object.entries(v)) {
    if (unstorableText(key)) bad(path, "has a key with a character the database cannot store");
    storable(item, Array.isArray(v) ? at(path, Number(key)) : at(path, key));
  }
};

/** `row`'s keys are column names written in this file, never taken from input. */
const insert = (table: Table, row: Row): Action => {
  const columns = Object.keys(row);
  for (const c of columns) if (JSONB.has(c)) storable(row[c], c);
  const values = columns.map((c, i) => (JSONB.has(c) ? `$${i + 1}::jsonb` : `$${i + 1}`));
  return {
    write: {
      table,
      statement: {
        text: `insert into ${table} (${columns.join(", ")}) values (${values.join(", ")}) ${RETURNING}`,
        params: columns.map((c) => (JSONB.has(c) ? JSON.stringify(row[c]) : row[c])),
      },
      dryRun: { dryRun: true, table, row },
    },
  };
};

const COPIED = "effective_week, week_starts_on, training_days, slots_per_week";
/**
 * One statement, so the active row is an exact copy of the proposal the database checks it against. It inserts nothing
 * where migration 0002 is missing or its gate would not fire in this session (disabled, or set to fire only on replicas).
 */
const ACTIVATE = `
  insert into plan_revisions (author, status, reason, plan, based_on, ${COPIED})
  select 'trainer', 'active', reason, plan, id, ${COPIED} from plan_revisions where id = $1 and status = 'proposed'
    and exists (
      select 1 from pg_trigger
      where tgname = 'plan_revisions_trainer_gate' and tgrelid = 'public.plan_revisions'::regclass
        and (tgenabled = 'A' or (tgenabled = 'O' and current_setting('session_replication_role') <> 'replica'))
    )
  ${RETURNING}`;

/**
 * One statement. A note on a session with no --letter takes the session's letter, so the app shows it before the next
 * workout of that letter; a history session without a rotation letter leaves it null.
 */
const NOTE = `
  insert into session_notes (author, kind, session_id, letter, week_start, body)
  select 'trainer', $1, $2::uuid, coalesce($3::text, (select letter from sessions where id = $2::uuid)), $4::date, $5
  ${RETURNING}`;

const LETTERS = ["A", "B", "C"] as const;

const sunday = (v: string, path: string): string => {
  const day = date(v, path);
  return weekStart(day) === day ? day : bad(path, `must be a Sunday, got ${day}`);
};

const WEEK_MS = 7 * 86_400_000;
const APPROVAL_OPTIONS = ["accept", "reject"];
const FACT_STATUSES = ["confirmed", "inferred", "retracted"] as const;

const options = (v: unknown): string[] => {
  const all = list(v, "options").map((o, i) => text(o, at("options", i)));
  return all.length > 0 ? all : bad("options", "must hold at least one option");
};

const question = (input: unknown): Row => {
  const o = object(input, "", ["body"], ["kind", "options", "context"]);
  return {
    body: text(o.body, "body"),
    ...(o.options === undefined ? {} : { options: options(o.options) }),
    ...(o.context === undefined ? {} : { context: text(o.context, "context") }),
  };
};

const approval = (input: unknown): Row => {
  const o = object(input, "", ["kind", "proposal", "body"], ["context"]);
  return {
    body: text(o.body, "body"),
    options: APPROVAL_OPTIONS,
    proposal_id: uuid(o.proposal, "proposal"),
    ...(o.context === undefined ? {} : { context: text(o.context, "context") }),
  };
};

const COMMANDS: Readonly<Record<string, Command>> = {
  context: {
    flags: ["weeks"],
    json: false,
    writes: false,
    action: ({ weeks = "4" }, _, now) => {
      const n = integer(/^\d+$/.test(weeks) ? Number(weeks) : weeks, "--weeks", 1, 52);
      return { read: (db) => trainerContext(db, new Date(now.getTime() - n * WEEK_MS)) };
    },
  },
  "propose-plan": {
    flags: [],
    json: true,
    writes: true,
    action: (_, input) => {
      const parsed = parseProposal(input);
      if (!parsed.ok) return bad("", parsed.error);
      const { rationale, plan, trainingDays, slotsPerWeek, effectiveWeek } = parsed.proposal;
      return insert("plan_revisions", {
        author: "trainer",
        status: "proposed",
        reason: rationale,
        plan,
        training_days: trainingDays,
        slots_per_week: slotsPerWeek,
        ...(effectiveWeek ? { effective_week: effectiveWeek } : {}),
      });
    },
  },
  "activate-plan": {
    flags: ["proposal"],
    json: false,
    writes: true,
    action: ({ proposal }) => {
      const id = uuid(proposal, "--proposal");
      return {
        write: {
          table: "plan_revisions",
          statement: { text: ACTIVATE, params: [id] },
          dryRun: { dryRun: true, activate: id },
          missing: "no such proposal, or the gate of db/migrations/0002_trainer_gate.sql is missing or disabled",
        },
      };
    },
  },
  note: {
    flags: ["session", "letter", "week"],
    json: true,
    writes: true,
    action: ({ session, letter, week }, input) => {
      if (session === undefined && letter === undefined && week === undefined) bad("", "a note needs --session, --letter or --week");
      // The app shows a note with a letter before every workout of that letter, so a week note must not carry one.
      if (session === undefined && week !== undefined && letter !== undefined) bad("--letter", "cannot go with --week unless --session is given");
      const row: Row = {
        author: "trainer",
        kind: session !== undefined ? "review" : week !== undefined ? "week" : "pre",
        session_id: session === undefined ? null : uuid(session, "--session"),
        letter: letter === undefined ? null : oneOf(letter, "--letter", LETTERS),
        week_start: week === undefined ? null : sunday(week, "--week"),
        body: text(object(input, "", ["body"]).body, "body"),
      };
      return {
        write: {
          table: "session_notes",
          statement: { text: NOTE, params: [row.kind, row.session_id, row.letter, row.week_start, row.body] },
          dryRun: { dryRun: true, table: "session_notes", row: Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null)) },
        },
      };
    },
  },
  ask: {
    flags: [],
    json: true,
    writes: true,
    action: (_, input) => {
      const kind = typeof input === "object" && input !== null && "kind" in input ? oneOf(input.kind, "kind", ["question", "plan-approval"]) : "question";
      return insert("trainer_questions", kind === "question" ? question(input) : approval(input));
    },
  },
  fact: {
    flags: [],
    json: true,
    writes: true,
    action: (_, input) => {
      const o = object(input, "", ["key", "value", "status", "source"], ["asOf"]);
      return insert("profile_facts", {
        key: text(o.key, "key"),
        value: o.value,
        status: oneOf(o.status, "status", FACT_STATUSES),
        source: text(o.source, "source"),
        ...(o.asOf === undefined ? {} : { as_of: date(o.asOf, "asOf") }),
      });
    },
  },
};

const USAGE = `usage: bun scripts/trainer.ts <${Object.keys(COMMANDS).join(" | ")}> [flags]`;

const fail = (code: 1 | 2, error: string, extra: Row = {}): Outcome => ({ code, output: { error, ...extra } });

/** A SQLSTATE is five digits or capitals with at least one digit, which tells it from a Node errno code such as EPIPE. */
const SQLSTATE = /^(?=.*\d)[0-9A-Z]{5}$/;

/** Postgres's messages name no part of the connection string; a driver's can quote all of it, so only the former print. */
const databaseFailure = (error: unknown): Outcome => {
  const code = (error as { code?: unknown } | null)?.code;
  if (error instanceof Error && typeof code === "string" && SQLSTATE.test(code)) return fail(1, error.message, { code });
  return fail(1, "database request failed", { name: error instanceof Error ? error.name : typeof error });
};

/** The trainer's connection string, or why it is refused. Only its role name is ever printed. */
const connection = (env: Deps["env"], allowMismatch: boolean): { readonly url: string } | Outcome => {
  if (env.BUN_CONFIG_VERBOSE_FETCH !== undefined) {
    return fail(2, "Unset BUN_CONFIG_VERBOSE_FETCH: it makes Bun print request headers, and the Neon driver sends the connection string in one.");
  }
  const url = env.BEND_TRAINER_DATABASE_URL;
  if (!url) return fail(2, "Set BEND_TRAINER_DATABASE_URL to the bend_trainer connection string.");
  let role: string;
  try {
    role = decodeURIComponent(new URL(url).username);
  } catch {
    return fail(2, "BEND_TRAINER_DATABASE_URL is not a valid URL.");
  }
  if (role === "bend_trainer" || allowMismatch) return { url };
  return fail(2, `BEND_TRAINER_DATABASE_URL connects as ${JSON.stringify(role)}, not bend_trainer. Pass --allow-role-mismatch to use it anyway.`);
};

export const run = async (argv: readonly string[], io: Io, deps: Deps): Promise<Outcome> => {
  const [name = "", ...args] = argv;
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) return fail(2, USAGE);
  const spec = {
    ...Object.fromEntries(command.flags.map((flag) => [flag, { type: "string" as const }])),
    ...(command.json ? { file: { type: "string" as const } } : {}),
    ...(command.writes ? { "dry-run": { type: "boolean" as const } } : {}),
    "allow-role-mismatch": { type: "boolean" as const },
  };
  let values: Readonly<Record<string, string | boolean | undefined>>;
  try {
    values = parseArgs({ args: [...args], options: spec, strict: true, allowPositionals: false }).values;
  } catch (e) {
    return fail(2, `${(e as Error).message} ${USAGE}`);
  }
  const file = values.file as string | undefined;
  let input: unknown;
  if (command.json) {
    let raw: string;
    try {
      raw = file === undefined ? await io.stdin() : await io.readFile(file);
    } catch {
      return fail(2, `cannot read ${file ?? "stdin"}`);
    }
    try {
      input = JSON.parse(raw);
    } catch {
      return fail(2, `${file ?? "stdin"} is not valid JSON`);
    }
  }
  let action: Action;
  try {
    action = command.action(Object.fromEntries(command.flags.map((flag) => [flag, values[flag] as string | undefined])), input, deps.now());
  } catch (e) {
    if (e instanceof ParseError) return fail(2, e.message);
    throw e;
  }
  if ("write" in action && values["dry-run"] === true) return { code: 0, output: action.write.dryRun };
  const target = connection(deps.env, values["allow-role-mismatch"] === true);
  if (!("url" in target)) return target;
  try {
    const db = deps.db(target.url);
    if ("read" in action) return { code: 0, output: await action.read(db) };
    const { table, statement, missing = "nothing was inserted" } = action.write;
    const [row] = await db.query(statement.text, statement.params);
    return row ? { code: 0, output: { table, ...row } } : fail(1, missing);
  } catch (e) {
    return databaseFailure(e);
  }
};

/**
 * `output` with the connection string and its password, raw and decoded, replaced by <redacted> in every string and
 * key. A driver's error, or a row, could quote any of them. Done before serializing, so the output stays valid JSON
 * whatever characters the password holds.
 */
export const redact = (output: unknown, url: string | undefined): unknown => {
  if (!url) return output;
  let raw = "";
  let decoded = "";
  try {
    raw = new URL(url).password;
    decoded = decodeURIComponent(raw);
  } catch {
    // An unparsable URL still has its whole string redacted.
  }
  const secrets = [url, raw, decoded].filter((secret) => secret !== "");
  const clean = (text: string) => secrets.reduce((out, secret) => out.replaceAll(secret, "<redacted>"), text);
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return clean(v);
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), walk(x)]));
    return v;
  };
  return walk(output);
};

if (import.meta.main) {
  const io: Io = { stdin: () => Bun.stdin.text(), readFile: (path) => readFile(path, "utf8") };
  const { code, output } = await run(process.argv.slice(2), io, { env: process.env, db: neonDb, now: () => new Date() });
  const json = JSON.stringify(redact(output, process.env.BEND_TRAINER_DATABASE_URL), null, 2);
  (code === 0 ? process.stdout : process.stderr).write(`${json}\n`);
  process.exitCode = code;
}
