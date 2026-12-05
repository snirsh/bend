import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { neonDb, type Row } from "../server/db.ts";
import { uuid } from "../server/trainer.ts";
import { bad, ParseError } from "../src/engine/validate.ts";
import { parseProposal } from "../src/plan/revision.ts";
import { weekStart } from "../src/plan/week.ts";
import {
  CONTEXT_WEEKS,
  dueOrders,
  gentle,
  localClock,
  madeUpVolume,
  gapOrders,
  nudgeDue,
  REVIEW_DAYS,
  reviewsDue,
  sessionNeeds,
  sessionWords,
  TIME_ZONE,
  waitsBehind,
  weeklyDue,
  weeklyWords,
  weekSettings,
  type Clock,
  type Context,
} from "./routine-core.ts";
import { redact, run as runTrainer, type Deps, type Io, type Outcome } from "./trainer.ts";

type Door = "context" | "note" | "ask" | "fact" | "propose-plan";
const DOORS: ReadonlySet<string> = new Set<Door>(["context", "note", "ask", "fact", "propose-plan"]);

export const trainer = (deps: Deps, name: Door, args: readonly string[], input = ""): Promise<Outcome> => {
  if (!DOORS.has(name)) throw new Error(`the routine runs only these scripts/trainer.ts commands: ${[...DOORS].join(", ")}`);
  return runTrainer([name, ...args], { stdin: async () => input, readFile: () => Promise.reject(new Error("the routine passes input on stdin")) }, deps);
};

type Write = { readonly name: Door; readonly args: readonly string[]; readonly input: (written: readonly Row[]) => string };
type Plan = { readonly writes: readonly Write[]; readonly skipped: readonly string[] };
type Day = { readonly ctx: Context; readonly clock: Clock; readonly timeZone: string; readonly now: string };
type Flags = Readonly<Record<string, string | undefined>>;
type Input = { readonly value: unknown; readonly raw: string };

type Command = {
  readonly flags: readonly string[];
  readonly json: boolean;
  readonly writes: boolean;
  readonly plan: (day: Day, flags: Flags, input: Input) => Plan | Outcome;
};

const fail = (code: 1 | 2, error: string): Outcome => ({ code, output: { error } });
const notDue = (reason: string): Outcome => fail(2, `not due: ${reason}`);
const write = (name: Door, args: readonly string[], input: unknown): Write => ({ name, args, input: () => JSON.stringify(input) });
const PROPOSAL_PLACEHOLDER = "00000000-0000-0000-0000-000000000000";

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
      const id = uuid(flags.session, "--session").toLowerCase();
      const words = sessionWords(value);
      const order = reviewsDue(ctx, clock).find((o) => o.session.id === id);
      if (!order) {
        const stored = ctx.sessions.find((s) => s.id === id);
        const behind = stored ? waitsBehind(ctx, stored) : null;
        if (behind) return notDue(`session ${id} gets its next note after session ${behind} gets its own`);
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
      const proposal = words.proposal;
      if (proposal) {
        if (proposal.effectiveWeek !== undefined && proposal.effectiveWeek !== week)
          bad("proposal.effectiveWeek", `must be ${week} or left out, got ${JSON.stringify(proposal.effectiveWeek)}`);
        const parsed = parseProposal({ ...proposal, effectiveWeek: week });
        if (!parsed.ok) return bad("proposal", parsed.error);
        parsed.proposal.plan.catalog.forEach((e, i) => gentle(e.name, `proposal.plan.catalog[${i}].name`));
        const madeUp = madeUpVolume(order.summary, ctx.activePlan, parsed.proposal);
        if (madeUp) bad("proposal", madeUp);
      }
      if (needs.includes("proposal")) writes.push(write("propose-plan", [], { ...(proposal ?? bad("proposal", "missing")), effectiveWeek: week }));
      if (needs.includes("approval")) {
        const pending = ctx.pendingProposals.find((p) => p.id === proposalId);
        const body = gentle(`Plan for the week of ${week}: accept or reject?`, "body");
        const context = pending ? pending.reason : words.proposal?.rationale;
        writes.push({
          name: "ask",
          args: [],
          input: (written) =>
            JSON.stringify({
              kind: "plan-approval",
              proposal: proposalId ?? written.find((row) => row.table === "plan_revisions")?.id ?? PROPOSAL_PLACEHOLDER,
              body,
              context,
            }),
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
      const to = order.letter === null ? ["--week", weekStart(clock.date)] : ["--letter", order.letter];
      return { writes: [write("note", to, { body: gentle(order.body, "body") })], skipped: [] };
    },
  },
  gaps: {
    flags: [],
    json: false,
    writes: true,
    plan: ({ ctx }) => {
      const ask = gapOrders(ctx).find((o) => o.duty === "ask");
      if (!ask) return notDue("a question is open, or nothing is missing");
      const options = ask.options.map((option, i) => gentle(option, `options[${i}]`));
      return { writes: [write("ask", [], { body: gentle(ask.body, "body"), options })], skipped: [] };
    },
  },
  fact: {
    flags: [],
    json: true,
    writes: true,
    plan: (_day, _flags, { raw }) => ({ writes: [{ name: "fact", args: [], input: () => raw }], skipped: [] }),
  },
};

/** trainer.ts offers --allow-role-mismatch on a wrong role; the routine has no such flag. */
const withoutRoleOverride = (outcome: Outcome): Outcome => {
  const error = (outcome.output as { error?: unknown }).error;
  if (typeof error !== "string" || !error.includes("--allow-role-mismatch")) return outcome;
  return { ...outcome, output: { error: error.replace(/ Pass --allow-role-mismatch.*$/, " The routine runs only as bend_trainer.") } };
};

const USAGE = `usage: bun scripts/routine.ts <${Object.keys(COMMANDS).join(" | ")}> [flags]`;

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
  if (context.code !== 0) return withoutRoleOverride(context);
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
