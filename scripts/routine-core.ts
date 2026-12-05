// The trainer routine's rules: what is due, and the checks on every text it writes. Pure: scripts/routine.ts reads the
// context, passes the clock, and makes every write.
import type { CalendarDate, SessionLetter } from "../src/engine/types.ts";
import { bad, object, text } from "../src/engine/validate.ts";
import { DEFAULT_WEEK, isTrainingDay, plusDays, weekday, weekStart, type WeekSettings } from "../src/plan/week.ts";

export const TIME_ZONE = "Asia/Jerusalem";
/** The coach's texts, in characters once trimmed. */
export const LIMITS = { review: 500, next: 300, week: 800, rationale: 600 } as const;
/** A session order carries the session and the ones before it, this many in all. */
export const RECENT = 6;
/** A session is due for review for this many days, its own date included. */
export const REVIEW_DAYS = 7;
/** A session order carries the check-ins of this many days, up to and including the session's. */
export const CHECKIN_DAYS = 14;
/** How many weeks of sessions, notes and questions the routine reads. */
export const CONTEXT_WEEKS = 6;
/** The weekly duty opens at 18:00 on the day before the week's first training day. */
export const EVENING_MINUTE = 18 * 60;

// The shapes `bun scripts/trainer.ts context` prints. server/trainer.ts builds them in SQL.

export type Revision = {
  readonly id: string;
  readonly author: "app" | "trainer" | "snir";
  readonly status: "proposed" | "active";
  readonly reason: string;
  readonly basedOn: string | null;
  readonly effectiveWeek: CalendarDate | null;
  readonly trainingDays: WeekSettings["trainingDays"];
  readonly slotsPerWeek: WeekSettings["slotsPerWeek"];
  readonly plan: { readonly minSessionsPerWeek?: WeekSettings["minSessionsPerWeek"] };
  readonly createdAt: string;
};
export type Pending = Revision & { readonly questionId: string | null; readonly verdict: string | null };
export type SetRow = {
  readonly exerciseOrder: number;
  readonly exerciseId: string | null;
  readonly exerciseName: string;
  readonly setNo: number;
  readonly weight: number | null;
  readonly weightBasis: "per_hand" | "combined" | null;
  readonly reps: number | null;
  readonly rir: number | null;
  readonly done: boolean;
};
export type Session = {
  readonly id: string;
  readonly date: CalendarDate;
  readonly label: string;
  readonly letter: SessionLetter | null;
  readonly source: "app" | "import" | "sync" | "import_xlsx";
  readonly tags: readonly string[];
  readonly recovery: string | null;
  readonly note: string | null;
  readonly sets: readonly SetRow[];
};
export type Answer = { readonly id: string; readonly body: string; readonly createdAt: string };
export type Question = {
  readonly id: string;
  readonly kind: "question" | "plan-approval";
  readonly proposalId: string | null;
  /** Set only on a plan-approval question. */
  readonly proposal: Revision | null;
  readonly body: string;
  readonly options: readonly string[] | null;
  readonly context: string | null;
  readonly createdAt: string;
  readonly answers: readonly Answer[];
};
export type Fact = {
  readonly key: string;
  readonly value: unknown;
  readonly status: "confirmed" | "inferred" | "retracted";
  readonly source: string;
  readonly asOf: CalendarDate | null;
  readonly createdAt: string;
};
export type Note = {
  readonly id: string;
  readonly author: "trainer" | "snir";
  readonly kind: "pre" | "review" | "week";
  readonly sessionId: string | null;
  readonly letter: SessionLetter | null;
  readonly weekStart: CalendarDate | null;
  readonly body: string;
  readonly revisionId: string | null;
  readonly createdAt: string;
};
export type Checkin = { readonly date: CalendarDate; readonly sleepHours: number | null; readonly bodyweightKg: number | null };
export type Context = {
  readonly activePlan: Revision | null;
  readonly pendingProposals: readonly Pending[];
  /** In date order, then insertion order. */
  readonly sessions: readonly Session[];
  readonly questions: readonly Question[];
  /** The latest row of each key. */
  readonly facts: readonly Fact[];
  /** Oldest first. */
  readonly notes: readonly Note[];
  /** Newest first. */
  readonly checkins: readonly Checkin[];
};

/** A wall clock in the routine's time zone: the date, and the minute of that day. */
export type Clock = { readonly date: CalendarDate; readonly minute: number };

type SessionNeed = "review" | "next";
type WeeklyNeed = "note" | "proposal" | "approval";
export type WeekSummary = WeekSettings & {
  /** The Sunday of the week that ended. */
  readonly week: CalendarDate;
  readonly sessions: readonly Session[];
  readonly checkins: readonly Checkin[];
  readonly done: number;
};

/** What the coach does next. `command` is the shell line that does it; `input` describes the JSON it reads. */
export type SessionOrder = {
  readonly duty: "session";
  readonly session: Session;
  readonly recent: readonly Session[];
  readonly checkins: readonly Checkin[];
  readonly nextLetter: SessionLetter;
  readonly needs: readonly SessionNeed[];
  readonly command: string;
  readonly input: Readonly<Partial<Record<SessionNeed, string>>>;
};
export type WeeklyOrder = {
  readonly duty: "weekly";
  /** The Sunday of the week the plan is for. */
  readonly week: CalendarDate;
  readonly summary: WeekSummary;
  readonly activePlan: Revision | null;
  readonly needs: readonly WeeklyNeed[];
  /** A proposal for the week that still needs its approval question. */
  readonly proposalId?: string;
  readonly command: string;
  readonly input: Readonly<Partial<Record<"note" | "proposal", string>>>;
};
export type NudgeOrder = {
  readonly duty: "nudge";
  /** The training day that passed with no session. */
  readonly day: CalendarDate;
  readonly letter: SessionLetter;
  readonly body: string;
  readonly command: string;
};
export type AskOrder = { readonly duty: "ask"; readonly key: string; readonly body: string; readonly options: readonly string[]; readonly command: string };
export type FactOrder = {
  readonly duty: "fact";
  readonly key: string;
  readonly questionId: string;
  readonly question: string;
  readonly answer: string;
  readonly command: string;
};
export type Order = SessionOrder | WeeklyOrder | NudgeOrder | AskOrder | FactOrder;

/** `now` on the wall clock of `timeZone`, never the machine's. Throws a RangeError for a zone Intl does not know. */
export const localClock = (now: Date, timeZone: string): Clock => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return { date: `${part("year")}-${part("month")}-${part("day")}` as CalendarDate, minute: Number(part("hour")) * 60 + Number(part("minute")) };
};

export const localDate = (iso: string, timeZone: string): CalendarDate => localClock(new Date(iso), timeZone).date;

/** The active plan's week, or the app's default while no plan is active. */
export const weekSettings = ({ activePlan }: Context): WeekSettings =>
  activePlan === null
    ? DEFAULT_WEEK
    : {
        trainingDays: activePlan.trainingDays,
        slotsPerWeek: activePlan.slotsPerWeek,
        minSessionsPerWeek: activePlan.plan.minSessionsPerWeek ?? DEFAULT_WEEK.minSessionsPerWeek,
      };

const NEXT_LETTER: Readonly<Record<SessionLetter, SessionLetter>> = { A: "B", B: "C", C: "A" };

/** The rotation letter after the latest session that has one; A when none has. */
export const nextLetter = ({ sessions }: Context): SessionLetter => {
  const last = sessions.filter((s) => s.letter !== null).at(-1)?.letter;
  return last ? NEXT_LETTER[last] : "A";
};

/**
 * A trainer review, then a trainer note for the next workout written at or after it. Both come from the stored notes,
 * so a run that stopped between the two writes leaves only the second to do.
 */
export const sessionNeeds = ({ notes }: Context, session: Session): SessionNeed[] => {
  const review = notes.find((n) => n.author === "trainer" && n.kind === "review" && n.sessionId === session.id);
  if (!review) return ["review", "next"];
  return notes.some((n) => n.author === "trainer" && n.kind === "pre" && n.createdAt >= review.createdAt) ? [] : ["next"];
};

/** App sessions of the last REVIEW_DAYS days that still need something from the trainer. */
export const reviewsDue = (ctx: Context, clock: Clock): SessionOrder[] => {
  const from = plusDays(clock.date, 1 - REVIEW_DAYS);
  const letter = nextLetter(ctx);
  const docs: Record<SessionNeed, string> = {
    review: `How the session went, for Snir: at most ${LIMITS.review} characters.`,
    next: `One focus for the next ${letter} workout: at most ${LIMITS.next} characters.`,
  };
  return ctx.sessions.flatMap((session, i): SessionOrder[] => {
    if (session.source === "import_xlsx" || session.date < from || session.date > clock.date) return [];
    const needs = sessionNeeds(ctx, session);
    if (needs.length === 0) return [];
    const since = plusDays(session.date, 1 - CHECKIN_DAYS);
    return [
      {
        duty: "session",
        session,
        recent: ctx.sessions.slice(Math.max(0, i + 1 - RECENT), i + 1),
        checkins: ctx.checkins.filter((c) => c.date >= since && c.date <= session.date),
        nextLetter: letter,
        needs,
        command: `bun scripts/routine.ts session --session ${session.id} --file <path>`,
        input: Object.fromEntries(needs.map((need) => [need, docs[need]])),
      },
    ];
  });
};

/**
 * The plan for a week is due from EVENING_MINUTE on the day before its first training day until that day ends, until
 * its trainer week note and a plan-approval question on a trainer proposal for it exist. Only local dates and minutes
 * are compared, so a change of clocks cannot move the window.
 */
export const weeklyDue = (ctx: Context, clock: Clock, settings: WeekSettings): WeeklyOrder | null => {
  const first = Math.min(...settings.trainingDays);
  const thisWeek = weekStart(clock.date);
  const week = [thisWeek, plusDays(thisWeek, 7)].find(
    (w) => (clock.date === plusDays(w, first - 1) && clock.minute >= EVENING_MINUTE) || clock.date === plusDays(w, first),
  );
  if (week === undefined) return null;
  const noted = ctx.notes.some((n) => n.author === "trainer" && n.kind === "week" && n.weekStart === week);
  const asked = ctx.questions.some((q) => q.proposal?.author === "trainer" && q.proposal.effectiveWeek === week);
  const proposal = asked ? undefined : ctx.pendingProposals.filter((p) => p.author === "trainer" && p.effectiveWeek === week && p.questionId === null).at(-1);
  const needs: WeeklyNeed[] = [];
  if (!noted) needs.push("note");
  if (!asked && !proposal) needs.push("proposal");
  if (!asked) needs.push("approval");
  if (needs.length === 0) return null;
  const ended = plusDays(week, -7);
  const sessions = ctx.sessions.filter((s) => s.date >= ended && s.date < week);
  const docs = {
    note: `The week that ended, and the focus of the week of ${week}: at most ${LIMITS.week} characters.`,
    proposal: `The JSON of scripts/trainer.ts propose-plan for the week of ${week}, without effectiveWeek: the routine sets it. The rationale is plain words, at most ${LIMITS.rationale} characters.`,
  };
  return {
    duty: "weekly",
    week,
    summary: { week: ended, sessions, checkins: ctx.checkins.filter((c) => c.date >= ended && c.date < week), done: sessions.length, ...settings },
    activePlan: ctx.activePlan,
    needs,
    ...(proposal ? { proposalId: proposal.id } : {}),
    command: "bun scripts/routine.ts weekly --file <path>",
    input: Object.fromEntries(needs.flatMap((need) => (need === "approval" ? [] : [[need, docs[need]]]))),
  };
};

export const nudgeText = (letter: SessionLetter): string => `Short on time today? A shorter ${letter} still counts: the first two exercises, then call it a day.`;

/**
 * One offer of a shorter session, on a training day with nothing logged yet, when the latest training day before it this
 * week passed with no session and the week's slots are not full.
 */
export const nudgeDue = (ctx: Context, clock: Clock, settings: WeekSettings, timeZone: string): NudgeOrder | null => {
  const today = clock.date;
  const week = weekStart(today);
  if (!isTrainingDay(settings, today) || ctx.sessions.some((s) => s.date === today)) return null;
  if (ctx.sessions.filter((s) => s.date >= week && s.date <= today).length >= settings.slotsPerWeek) return null;
  const earlier = settings.trainingDays.filter((d) => d < weekday(today));
  if (earlier.length === 0) return null;
  const day = plusDays(week, Math.max(...earlier));
  if (ctx.sessions.some((s) => s.date === day)) return null;
  // A week note written after `day` is the nudge for it. The weekly note is written by the end of the week's first
  // training day, which is never after `day`, so it never counts.
  if (ctx.notes.some((n) => n.author === "trainer" && n.kind === "week" && n.weekStart === week && localDate(n.createdAt, timeZone) > day)) return null;
  const letter = nextLetter(ctx);
  return { duty: "nudge", day, letter, body: nudgeText(letter), command: "bun scripts/routine.ts nudge" };
};

/** Words that scold. The routine offers; it never makes a session something owed. */
const BANNED: readonly RegExp[] = [
  /\bmake[\s-]*up\b/i,
  /\bcatch[\s-]*up\b/i,
  /\bbehind\b/i,
  /\bmissed\b/i,
  /\bextra[\s-]+(?:sets?|volume)\b/i,
  /\bdouble[\s-]*up\b/i,
  /\bpenal(?:ty|ties|i[sz]e[sd]?|i[sz]ing)\b/i,
];

/** The banned phrases `text` holds, as written there. Empty when it passes. */
export const tone = (text: string): string[] => BANNED.flatMap((phrase) => phrase.exec(text)?.[0] ?? []);

/** `s`, unless it holds a banned phrase. */
export const gentle = (s: string, path: string): string => {
  const banned = tone(s);
  return banned.length === 0 ? s : bad(path, `must not say ${banned.map((p) => JSON.stringify(p)).join(", ")}`);
};

/** `v` trimmed, when it is a non-empty, gentle text of at most `limit` characters. */
export const say = (v: unknown, path: string, limit: number): string => {
  const trimmed = text(v, path).trim();
  const length = [...trimmed].length;
  return length > limit ? bad(path, `must be at most ${limit} characters, got ${length}`) : gentle(trimmed, path);
};

/** The coach's input for a session order. Each text is checked; which ones it must hold depends on the order. */
export const sessionWords = (input: unknown): Partial<Record<SessionNeed, string>> => {
  const o = object(input, "", [], ["review", "next"]);
  return {
    ...(o.review === undefined ? {} : { review: say(o.review, "review", LIMITS.review) }),
    ...(o.next === undefined ? {} : { next: say(o.next, "next", LIMITS.next) }),
  };
};

export type WeeklyWords = { readonly note?: string; readonly proposal?: Readonly<Record<string, unknown>> & { readonly rationale: string } };

/** The coach's input for a weekly order. scripts/trainer.ts checks the rest of the proposal. */
export const weeklyWords = (input: unknown): WeeklyWords => {
  const o = object(input, "", [], ["note", "proposal"]);
  if (o.proposal !== undefined && (typeof o.proposal !== "object" || o.proposal === null || Array.isArray(o.proposal)))
    bad("proposal", "must be the input of propose-plan");
  const proposal = o.proposal as Readonly<Record<string, unknown>> | undefined;
  return {
    ...(o.note === undefined ? {} : { note: say(o.note, "note", LIMITS.week) }),
    ...(proposal === undefined ? {} : { proposal: { ...proposal, rationale: say(proposal.rationale, "proposal.rationale", LIMITS.rationale) } }),
  };
};

type Gap = {
  readonly key: string;
  /** The fact keys that answer it, `key` first. */
  readonly keys: readonly string[];
  readonly body: string;
  /** Two to four quick answers. Snir may answer in his own words instead. */
  readonly options: readonly string[];
  /** Whether the history already answers it. */
  readonly fromHistory?: (ctx: Context) => boolean;
};

/** What the trainer asks for, in this order, when nothing stored answers it. */
export const GAPS: readonly Gap[] = [
  {
    key: "goal",
    keys: ["goal", "goals"],
    body: "What do you most want from training right now?",
    options: ["Get stronger", "Build muscle", "Feel fitter", "Stay consistent"],
  },
  {
    key: "session_minutes",
    keys: ["session_minutes", "session_length"],
    body: "How long can a usual session be?",
    options: ["30 minutes", "45 minutes", "60 minutes", "Longer"],
  },
  {
    key: "sleep_hours",
    keys: ["sleep_hours", "sleep"],
    body: "How many hours do you usually sleep?",
    options: ["Under 6", "6 to 7", "7 to 8", "Over 8"],
    fromHistory: ({ checkins }) => checkins.some((c) => c.sleepHours !== null),
  },
  { key: "limitations", keys: ["limitations", "injuries", "injury"], body: "Is there any pain or injury to train around?", options: ["None", "Yes, I will explain"] },
];

const latest = <T extends { readonly createdAt: string }>(rows: readonly T[]): T | undefined =>
  rows.reduce<T | undefined>((a, b) => (a && a.createdAt >= b.createdAt ? a : b), undefined);

const known = (ctx: Context, gap: Gap): boolean => ctx.facts.some((f) => gap.keys.includes(f.key) && f.status !== "retracted") || (gap.fromHistory?.(ctx) ?? false);

/**
 * A fact order for each gap Snir answered since its last fact row, while no fact holds it. Then, only while no question
 * at all is open, one question: the first gap nothing answers and no fact order is waiting on.
 */
export const nextGap = (ctx: Context): (FactOrder | AskOrder)[] => {
  const facts = GAPS.flatMap((gap): FactOrder[] => {
    const rows = ctx.facts.filter((f) => gap.keys.includes(f.key));
    if (rows.some((f) => f.status !== "retracted")) return [];
    const answer = latest(ctx.questions.filter((q) => q.body === gap.body).flatMap((q) => q.answers.map((a) => ({ ...a, questionId: q.id }))));
    const fact = latest(rows);
    if (!answer || (fact && answer.createdAt <= fact.createdAt)) return [];
    return [{ duty: "fact", key: gap.key, questionId: answer.questionId, question: gap.body, answer: answer.body, command: "bun scripts/routine.ts fact --file <path>" }];
  });
  if (ctx.questions.some((q) => q.answers.length === 0)) return facts;
  const gap = GAPS.find((g) => !known(ctx, g) && !facts.some((f) => f.key === g.key));
  return gap ? [...facts, { duty: "ask", key: gap.key, body: gap.body, options: gap.options, command: "bun scripts/routine.ts gaps" }] : facts;
};

/** Everything due now, in the order to do it. */
export const dueOrders = (ctx: Context, clock: Clock, timeZone: string): Order[] => {
  const settings = weekSettings(ctx);
  return [...reviewsDue(ctx, clock), weeklyDue(ctx, clock, settings), nudgeDue(ctx, clock, settings, timeZone), ...nextGap(ctx)].filter((o) => o !== null);
};
