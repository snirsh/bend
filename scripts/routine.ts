// The trainer routine: what the coach does next, and the writes that do it. Every read and write runs a
// scripts/trainer.ts command in this process, so its role check, refusals and redaction hold here too. Plans are only
// ever proposed: each proposal goes to Snir as a plan-approval question.
// Usage: bun scripts/routine.ts <command> [flags]   (connects to BEND_TRAINER_DATABASE_URL; JSON from --file or stdin)
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { neonDb, type Row } from "../server/db.ts";
import { uuid } from "../server/trainer.ts";
import { bad, ParseError } from "../src/engine/validate.ts";
import { weekStart } from "../src/plan/week.ts";
import {
  CONTEXT_WEEKS,
  dueOrders,
  gentle,
  localClock,
  nextGap,
  nudgeDue,
  REVIEW_DAYS,
  reviewsDue,
  sessionNeeds,
  sessionWords,
  TIME_ZONE,
  weeklyDue,
  weeklyWords,
  weekSettings,
  type Clock,
  type Context,
} from "./routine-core.ts";
import { redact, run as runTrainer, type Deps, type Io, type Outcome } from "./trainer.ts";

type Door = "context" | "note" | "ask" | "fact" | "propose-plan";
const DOORS: ReadonlySet<string> = new Set<Door>(["context", "note", "ask", "fact", "propose-plan"]);

/** The routine's one way to the database: one of these scripts/trainer.ts commands, with `input` as its stdin. */
export const trainer = (deps: Deps, name: Door, args: readonly string[], input = ""): Promise<Outcome> => {
  if (!DOORS.has(name)) throw new Error(`the routine runs only these scripts/trainer.ts commands: ${[...DOORS].join(", ")}`);
  return runTrainer([name, ...args], { stdin: async () => input, readFile: () => Promise.reject(new Error("the routine passes input on stdin")) }, deps);
};

/** One trainer.ts write. `input` gets the rows written so far in this run, so a question can name the proposal before it. */
type Write = { readonly name: Door; readonly args: readonly string[]; readonly input: (written: readonly Row[]) => string };
/** What a command writes, in order, and the parts of its duty that already exist. */
type Plan = { readonly writes: readonly Write[]; readonly skipped: readonly string[] };
/** What a command sees once the context is read. */
type Day = { readonly ctx: Context; readonly clock: Clock; readonly timeZone: string; readonly now: string };
type Flags = Readonly<Record<string, string | undefined>>;
type Input = { readonly value: unknown; readonly raw: string };

type Command = {
  /** Its own flags, each taking a value. */
  readonly flags: readonly string[];
  /** Whether it reads a JSON object from --file or stdin. */
  readonly json: boolean;
  /** Whether it writes, and so takes --dry-run. */
  readonly writes: boolean;
  /** Its writes, or its outcome when it has none. Throws a ParseError on bad input. */
  readonly plan: (day: Day, flags: Flags, input: Input) => Plan | Outcome;
};

const fail = (code: 1 | 2, error: string): Outcome => ({ code, output: { error } });
const notDue = (reason: string): Outcome => fail(2, `not due: ${reason}`);
const write = (name: Door, args: readonly string[], input: unknown): Write => ({ name, args, input: () => JSON.stringify(input) });
/** Stands in for a proposal that only the real run will write, so its question can be checked with a dry run first. */
const NIL = "00000000-0000-0000-0000-000000000000";

const COMMANDS: Readonly<Record<string, Command>> = {
  due: {
    flags: [],
    json: false,
    writes: false,
    plan: ({ ctx, clock, timeZone, now }) => {
      const orders = dueOrders(ctx, clock, timeZone);
      const tz = timeZone === TIME_ZONE ? "" : ` --tz ${timeZone}`;
      return { code: 0, output: { now, timeZone, today: clock.date, orders: orders.map((o) => ({ ...o, command: `${o.command}${tz}` })) } };
    },
  },
  session: {
    flags: ["session"],
    json: true,
    writes: true,
    plan: ({ ctx, clock }, flags, { value }) => {
      const id = uuid(flags.session, "--session");
      const words = sessionWords(value);
      const order = reviewsDue(ctx, clock).find((o) => o.session.id === id);
      if (!order) {
        const stored = ctx.sessions.find((s) => s.id === id);
        return notDue(
          stored && sessionNeeds(ctx, stored).length === 0 ? `session ${id} is already reviewed` : `session ${id} is not an app session of the last ${REVIEW_DAYS} days`,
        );
      }
      return {
        writes: order.needs.map((need) =>
          need === "review"
            ? write("note", ["--session", id], { body: words.review ?? bad("review", "missing") })
            : write("note", ["--letter", order.nextLetter], { body: words.next ?? bad("next", "missing") }),
        ),
        skipped: (["review", "next"] as const).filter((part) => !order.needs.includes(part)),
      };
    },
  },
  weekly: {
    flags: [],
    json: true,
    writes: true,
    plan: ({ ctx, clock }, _, { value }) => {
      const words = weeklyWords(value);
      const order = weeklyDue(ctx, clock, weekSettings(ctx));
      if (!order)
        return notDue("the week's note and plan question exist, or it is not between 18:00 the day before the week's first training day and the end of that day");
      const { week, needs, proposalId } = order;
      const writes: Write[] = [];
      if (needs.includes("note")) writes.push(write("note", ["--week", week], { body: words.note ?? bad("note", "missing") }));
      if (needs.includes("proposal")) {
        const proposal = words.proposal ?? bad("proposal", "missing");
        if (proposal.effectiveWeek !== undefined && proposal.effectiveWeek !== week)
          bad("proposal.effectiveWeek", `must be ${week} or left out, got ${JSON.stringify(proposal.effectiveWeek)}`);
        writes.push(write("propose-plan", [], { ...proposal, effectiveWeek: week }));
      }
      if (needs.includes("approval")) {
        const pending = ctx.pendingProposals.find((p) => p.id === proposalId);
        const body = gentle(`Plan for the week of ${week}: accept or reject?`, "body");
        const context = pending ? gentle(pending.reason, "rationale") : words.proposal?.rationale;
        writes.push({
          name: "ask",
          args: [],
          input: (written) =>
            JSON.stringify({ kind: "plan-approval", proposal: proposalId ?? written.find((row) => row.table === "plan_revisions")?.id ?? NIL, body, context }),
        });
      }
      return { writes, skipped: (["note", "proposal", "approval"] as const).filter((part) => !needs.includes(part)) };
    },
  },
  nudge: {
    flags: [],
    json: false,
    writes: true,
    plan: ({ ctx, clock, timeZone }) => {
      const order = nudgeDue(ctx, clock, weekSettings(ctx), timeZone);
      if (!order) return notDue("no training day this week passed without a session and without its nudge");
      return { writes: [write("note", ["--week", weekStart(clock.date)], { body: gentle(order.body, "body") })], skipped: [] };
    },
  },
  gaps: {
    flags: [],
    json: false,
    writes: true,
    plan: ({ ctx }) => {
      const ask = nextGap(ctx).find((o) => o.duty === "ask");
      if (!ask) return notDue("a question is open, or nothing is missing");
      const options = ask.options.map((option, i) => gentle(option, `options[${i}]`));
      return { writes: [write("ask", [], { body: gentle(ask.body, "body"), options })], skipped: [] };
    },
  },
  fact: {
    flags: [],
    json: true,
    writes: true,
    // Any fact the coach learns, not only an answer to a gap question. trainer.ts checks the input.
    plan: (_day, _flags, { raw }) => ({ writes: [{ name: "fact", args: [], input: () => raw }], skipped: [] }),
  },
};

const USAGE = `usage: bun scripts/routine.ts <${Object.keys(COMMANDS).join(" | ")}> [flags]`;

/**
 * Checks every write with a trainer.ts dry run, so a bad one writes nothing, then writes them in order. A write that
 * fails after others went in leaves them in place: the next run derives what is still missing from the stored rows.
 */
const apply = async (deps: Deps, { writes, skipped }: Plan, dryRun: boolean): Promise<Outcome> => {
  const checked: unknown[] = [];
  for (const w of writes) {
    const outcome = await trainer(deps, w.name, [...w.args, "--dry-run"], w.input([]));
    if (outcome.code !== 0) return outcome;
    checked.push(outcome.output);
  }
  if (dryRun) return { code: 0, output: { dryRun: true, writes: checked } };
  const written: Row[] = [];
  for (const w of writes) {
    const outcome = await trainer(deps, w.name, w.args, w.input(written));
    if (outcome.code !== 0) return { code: 1, output: { written, failed: outcome.output } };
    written.push(outcome.output as Row);
  }
  return { code: 0, output: { written, skipped } };
};

export const run = async (argv: readonly string[], io: Io, deps: Deps): Promise<Outcome> => {
  const [name = "", ...args] = argv;
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) return fail(2, USAGE);
  const spec = {
    ...Object.fromEntries(command.flags.map((flag) => [flag, { type: "string" as const }])),
    ...(command.json ? { file: { type: "string" as const } } : {}),
    ...(command.writes ? { "dry-run": { type: "boolean" as const } } : {}),
    tz: { type: "string" as const },
  };
  let values: Readonly<Record<string, string | boolean | undefined>>;
  try {
    values = parseArgs({ args: [...args], options: spec, strict: true, allowPositionals: false }).values;
  } catch (e) {
    return fail(2, `${(e as Error).message} ${USAGE}`);
  }
  const now = deps.now();
  const timeZone = (values.tz as string | undefined) ?? TIME_ZONE;
  let clock: Clock;
  try {
    clock = localClock(now, timeZone);
  } catch {
    return fail(2, `--tz: must be an IANA time zone such as ${TIME_ZONE}, got ${JSON.stringify(timeZone)}`);
  }
  const file = values.file as string | undefined;
  let raw = "";
  let value: unknown;
  if (command.json) {
    try {
      raw = file === undefined ? await io.stdin() : await io.readFile(file);
    } catch {
      return fail(2, `cannot read ${file ?? "stdin"}`);
    }
    try {
      value = JSON.parse(raw);
    } catch {
      return fail(2, `${file ?? "stdin"} is not valid JSON`);
    }
  }
  const context = await trainer(deps, "context", ["--weeks", String(CONTEXT_WEEKS)]);
  if (context.code !== 0) return context;
  let result: Plan | Outcome;
  try {
    const flags = Object.fromEntries(command.flags.map((flag) => [flag, values[flag] as string | undefined]));
    result = command.plan({ ctx: context.output as Context, clock, timeZone, now: now.toISOString() }, flags, { value, raw });
  } catch (e) {
    if (e instanceof ParseError) return fail(2, e.message);
    throw e;
  }
  return "code" in result ? result : apply(deps, result, values["dry-run"] === true);
};

if (import.meta.main) {
  const io: Io = { stdin: () => Bun.stdin.text(), readFile: (path) => readFile(path, "utf8") };
  const { code, output } = await run(process.argv.slice(2), io, { env: process.env, db: neonDb, now: () => new Date() });
  const json = JSON.stringify(redact(output, process.env.BEND_TRAINER_DATABASE_URL), null, 2);
  (code === 0 ? process.stdout : process.stderr).write(`${json}\n`);
  process.exitCode = code;
}
