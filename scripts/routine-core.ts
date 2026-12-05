import type { CalendarDate, Plan, SessionLetter } from "../src/engine/types.ts";
import { bad, object, parsePlan, text } from "../src/engine/validate.ts";
import type { Proposal } from "../src/plan/revision.ts";
import { DEFAULT_WEEK, isTrainingDay, plusDays, weekday, weekMinimum, weekStart, type WeekSettings } from "../src/plan/week.ts";

export const TIME_ZONE = "Asia/Jerusalem";
export const LIMITS = { review: 500, next: 300, week: 800, rationale: 600 } as const;
export const RECENT = 6;
export const REVIEW_DAYS = 7;
export const CHECKIN_DAYS = 14;
export const CONTEXT_WEEKS = 6;
export const EVENING_MINUTE = 18 * 60;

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
  readonly sessions: readonly Session[];
  readonly questions: readonly Question[];
  readonly facts: readonly Fact[];
  readonly notes: readonly Note[];
  readonly checkins: readonly Checkin[];
};

export type Clock = { readonly date: CalendarDate; readonly minute: number };

type SessionNeed = "review" | "next";
type WeeklyNeed = "note" | "proposal" | "approval";
export type WeekSummary = WeekSettings & {
  readonly ended: CalendarDate;
  readonly sessions: readonly Session[];
  readonly checkins: readonly Checkin[];
  readonly done: number;
};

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
  readonly week: CalendarDate;
  readonly summary: WeekSummary;
  readonly activePlan: Revision | null;
  readonly needs: readonly WeeklyNeed[];
  readonly proposalId?: string;
  readonly command: string;
  readonly input: Readonly<Partial<Record<"note" | "proposal", string>>>;
};
export type NudgeOrder = {
  readonly duty: "nudge";
  readonly day: CalendarDate;
  readonly letter: SessionLetter | null;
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

/** Throws a RangeError for a zone Intl does not know. */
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

export const weekSettings = ({ activePlan }: Context): WeekSettings =>
  activePlan === null
    ? DEFAULT_WEEK
    : {
        trainingDays: activePlan.trainingDays,
        slotsPerWeek: activePlan.slotsPerWeek,
        minSessionsPerWeek: activePlan.plan.minSessionsPerWeek ?? DEFAULT_WEEK.minSessionsPerWeek,
      };

const NEXT_LETTER: Readonly<Record<SessionLetter, SessionLetter>> = { A: "B", B: "C", C: "A" };

/** Sessions that set the app's rotation. The app's history never holds spreadsheet sessions, so neither does this. */
const rotating = ({ sessions }: Context): readonly Session[] => sessions.filter((s) => s.source !== "import_xlsx" && s.letter !== null);

export const nextLetter = (ctx: Context): SessionLetter => {
  const last = rotating(ctx).at(-1)?.letter;
  return last ? NEXT_LETTER[last] : "A";
};

const isNudge = (n: Note): boolean => n.body === nudgeText(n.letter) || n.body === nudgeText(null);

/**
 * The trainer reviews still without their note for the next workout, oldest first. In date order, each trainer pre note
 * that is not a nudge belongs to the latest review still without one. Only reviews of app sessions in view take part:
 * the routine never writes a next note for any other, so one could never stop waiting.
 */
const waitingReviews = ({ notes, sessions }: Context): readonly string[] => {
  const advanceable = new Set(sessions.filter((s) => s.source !== "import_xlsx").map((s) => s.id));
  const waiting: string[] = [];
  // A review and its follow-up can share a millisecond, so a tie puts the review first.
  const order = (n: Note) => `${n.createdAt}${n.kind === "review" ? 0 : 1}`;
  for (const n of [...notes].sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0))) {
    if (n.author !== "trainer") continue;
    if (n.kind === "review" && n.sessionId !== null && advanceable.has(n.sessionId)) waiting.push(n.id);
    else if (n.kind === "pre" && !isNudge(n)) waiting.pop();
  }
  return waiting;
};

const reviewOf = (notes: readonly Note[], session: Session): Note | undefined =>
  notes.find((n) => n.author === "trainer" && n.kind === "review" && n.sessionId === session.id);

/**
 * What a session still needs from the trainer. A next note goes to the latest review still without one, so while a
 * later review also waits, this one waits too: only the latest is offered, and each note lands on its own review.
 */
export const sessionNeeds = (ctx: Context, session: Session): SessionNeed[] => {
  const review = reviewOf(ctx.notes, session);
  if (!review) return ["review", "next"];
  return waitingReviews(ctx).at(-1) === review.id ? ["next"] : [];
};

/** The session whose review gets its next note before this one's, or null when this one is not waiting behind another. */
export const waitsBehind = (ctx: Context, session: Session): string | null => {
  const { notes } = ctx;
  const review = reviewOf(notes, session);
  const waiting = waitingReviews(ctx);
  if (!review || !waiting.includes(review.id) || waiting.at(-1) === review.id) return null;
  return notes.find((n) => n.id === waiting.at(-1))?.sessionId ?? null;
};

export const reviewsDue = (ctx: Context, clock: Clock): SessionOrder[] => {
  const from = plusDays(clock.date, 1 - REVIEW_DAYS);
  const letter = nextLetter(ctx);
  const docs: Record<SessionNeed, string> = {
    review: `How the session went, for Snir: at most ${LIMITS.review} characters.`,
    next: `One focus for the next ${letter} workout: at most ${LIMITS.next} characters.`,
  };
  return ctx.sessions.flatMap((session, i): SessionOrder[] => {
    if (session.source === "import_xlsx" || session.date > clock.date) return [];
    const needs = sessionNeeds(ctx, session);
    // A review already written still gets its next note after the review window, or the reviews before it would wait for good.
    if (needs.length === 0 || (needs.includes("review") && session.date < from)) return [];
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

export const weeklyDue = (ctx: Context, clock: Clock, settings: WeekSettings): WeeklyOrder | null => {
  const first = Math.min(...settings.trainingDays);
  const thisWeek = weekStart(clock.date);
  const planEvening = (w: CalendarDate): boolean => (clock.date === plusDays(w, first - 1) && clock.minute >= EVENING_MINUTE) || clock.date === plusDays(w, first);
  const week = [thisWeek, plusDays(thisWeek, 7)].find(planEvening);
  if (week === undefined) return null;
  const ended = plusDays(week, -7);
  const sessions = ctx.sessions.filter((s) => s.date >= ended && s.date < week);
  const summary: WeekSummary = { ended, sessions, checkins: ctx.checkins.filter((c) => c.date >= ended && c.date < week), done: sessions.length, ...settings };
  const noted = ctx.notes.some((n) => n.author === "trainer" && n.kind === "week" && n.weekStart === week);
  const asked = ctx.questions.some((q) => q.proposal?.author === "trainer" && q.proposal.effectiveWeek === week);
  const proposal = asked
    ? undefined
    : ctx.pendingProposals.filter((p) => p.author === "trainer" && p.effectiveWeek === week && p.questionId === null && askable(summary, ctx.activePlan, p)).at(-1);
  const needs: WeeklyNeed[] = [];
  if (!noted) needs.push("note");
  if (!asked && !proposal) needs.push("proposal");
  if (!asked) needs.push("approval");
  if (needs.length === 0) return null;
  const docs = {
    note: `The week that ended, and the focus of the week of ${week}: at most ${LIMITS.week} characters.`,
    proposal: `The JSON of scripts/trainer.ts propose-plan for the week of ${week}, without effectiveWeek: the routine sets it. The rationale is plain words, at most ${LIMITS.rationale} characters.`,
  };
  return {
    duty: "weekly",
    week,
    summary,
    activePlan: ctx.activePlan,
    needs,
    ...(proposal ? { proposalId: proposal.id } : {}),
    command: "bun scripts/routine.ts weekly --file <path>",
    input: Object.fromEntries(needs.flatMap((need) => (need === "approval" ? [] : [[need, docs[need]]]))),
  };
};

export const nudgeText = (letter: SessionLetter | null): string =>
  `Short on time? A shorter ${letter ?? "workout"} still counts: the first two exercises, then call it a day.`;

export const nudgeDue = (ctx: Context, clock: Clock, settings: WeekSettings, timeZone: string): NudgeOrder | null => {
  const today = clock.date;
  const week = weekStart(today);
  if (!isTrainingDay(settings, today) || ctx.sessions.some((s) => s.date === today)) return null;
  if (ctx.sessions.filter((s) => s.date >= week && s.date <= today).length >= settings.slotsPerWeek) return null;
  const earlier = settings.trainingDays.filter((d) => d < weekday(today));
  if (earlier.length === 0) return null;
  const day = plusDays(week, Math.max(...earlier));
  if (ctx.sessions.some((s) => s.date === day)) return null;
  const letter = rotating(ctx).length > 0 ? nextLetter(ctx) : null;
  const forNext = (n: Note) => (n.kind === "week" ? n.weekStart === week : n.kind === "pre" && letter !== null && n.letter === letter);
  if (ctx.notes.some((n) => n.author === "trainer" && forNext(n) && localDate(n.createdAt, timeZone) > day)) return null;
  const body = nudgeText(letter);
  // The note the app shows first before that workout (src/app/trainer-notes.ts notesFor). A nudge there already stands.
  const shown = ctx.notes.filter((n) => (n.kind === "week" ? n.weekStart === week : letter !== null && n.letter === letter)).at(-1);
  if (shown?.body === body) return null;
  return { duty: "nudge", day, letter, body, command: "bun scripts/routine.ts nudge" };
};

const BANNED: readonly RegExp[] = [
  // Up to three words may sit inside, as in "make Monday up", unless the last is a verb of its own, as in "make sure you warm up".
  /\b(?:mak(?:e|es|ing)|made)(?:[\s-]*|\s+(?:[\w']+\s+){1,3}(?<!\b(?:warm|ease|set|speed|build|step|pick|scale|sum|line|loosen|follow|wake|keep|end|start|mix|fill|add|show|open|look|use)\s))ups?\b/i,
  /\b(?:catch(?:es|ing)?|caught)(?:[\s-]*|\s+(?:[\w']+\s+){1,2})up\b/i,
  /\bbehind\b/i,
  /\bmissed\b/i,
  /\bextra[\s-]*(?:(?:\d+|a|one|two|three|four|five|few|couple|of)\s+){0,3}(?:sets?|volume)\b/i,
  /\bdoubl(?:e|es|ed|ing)[\s-]*up\b/i,
  /\bpenal(?:ty|ties|i[sz]e[sd]?|i[sz]ing)\b/i,
];

/** The text as Snir reads it: compatibility forms folded, invisible characters gone, every dash a hyphen. */
const asRead = (text: string): string =>
  text
    .normalize("NFKC")
    .replace(/[\p{Cf}\p{Mn}\u115f\u1160\u3164\uffa0]/gu, "")
    .replace(/[\p{Pd}\u2212\u2043]/gu, "-");

export const bannedPhrases = (text: string): string[] => BANNED.flatMap((phrase) => phrase.exec(asRead(text))?.[0] ?? []);

const daySets = (plan: Plan, letter: SessionLetter): number => {
  const sets = new Map(plan.catalog.map((e) => [e.id, e.sets]));
  return plan.days[letter].blocks.flatMap((b) => (b.kind === "superset" ? [...b.exercises] : [b.exercise])).reduce((n, id) => n + (sets.get(id) ?? 0), 0);
};

/** The sets a week of `plan` asks for: the mean of its three days, times the slots. */
export const weekSets = (plan: Plan, slotsPerWeek: number): number =>
  Math.round(((daySets(plan, "A") + daySets(plan, "B") + daySets(plan, "C")) * slotsPerWeek * 10) / 3) / 10;

/**
 * Why `proposal` asks for more sets a week than the active plan after a week below its minimum, or null. Nothing is
 * made up for a session that did not happen. An active plan the engine cannot read gives no baseline.
 */
export const madeUpVolume = (summary: WeekSummary, active: Revision | null, proposal: Proposal): string | null => {
  if (active === null || summary.done >= weekMinimum(summary)) return null;
  const { minSessionsPerWeek: _, ...engine } = active.plan as Readonly<Record<string, unknown>>;
  const current = parsePlan(engine);
  if (!current.ok) return null;
  const before = weekSets(current.plan, active.slotsPerWeek);
  const after = weekSets(proposal.plan, proposal.slotsPerWeek);
  return after > before ? `must not add sets after a week below its minimum: ${after} sets a week, up from ${before}` : null;
};

/** A stored proposal the routine may ask Snir about: the engine reads its plan, its names are gentle, and it adds no sets after a short week. */
const askable = (summary: WeekSummary, active: Revision | null, p: Revision): boolean => {
  const { minSessionsPerWeek: _, ...engine } = p.plan as Readonly<Record<string, unknown>>;
  const parsed = parsePlan(engine);
  if (!parsed.ok || bannedPhrases(p.reason).length > 0 || parsed.plan.catalog.some((e) => bannedPhrases(e.name).length > 0)) return false;
  return madeUpVolume(summary, active, { rationale: p.reason, plan: parsed.plan, trainingDays: p.trainingDays, slotsPerWeek: p.slotsPerWeek }) === null;
};

export const gentle = (s: string, path: string): string => {
  const banned = bannedPhrases(s);
  return banned.length === 0 ? s : bad(path, `must not say ${banned.map((p) => JSON.stringify(p)).join(", ")}`);
};

export const coachText = (v: unknown, path: string, limit: number): string => {
  const trimmed = text(v, path).trim();
  const length = [...trimmed].length;
  return length > limit ? bad(path, `must be at most ${limit} characters, got ${length}`) : gentle(trimmed, path);
};

export const sessionWords = (input: unknown): Partial<Record<SessionNeed, string>> => {
  const o = object(input, "", [], ["review", "next"]);
  return {
    ...(o.review === undefined ? {} : { review: coachText(o.review, "review", LIMITS.review) }),
    ...(o.next === undefined ? {} : { next: coachText(o.next, "next", LIMITS.next) }),
  };
};

export type WeeklyWords = { readonly note?: string; readonly proposal?: Readonly<Record<string, unknown>> & { readonly rationale: string } };

export const weeklyWords = (input: unknown): WeeklyWords => {
  const o = object(input, "", [], ["note", "proposal"]);
  if (o.proposal !== undefined && (typeof o.proposal !== "object" || o.proposal === null || Array.isArray(o.proposal)))
    bad("proposal", "must be the input of propose-plan");
  const proposal = o.proposal as Readonly<Record<string, unknown>> | undefined;
  return {
    ...(o.note === undefined ? {} : { note: coachText(o.note, "note", LIMITS.week) }),
    ...(proposal === undefined ? {} : { proposal: { ...proposal, rationale: coachText(proposal.rationale, "proposal.rationale", LIMITS.rationale) } }),
  };
};

type Gap = {
  readonly key: string;
  readonly keys: readonly string[];
  readonly body: string;
  readonly options: readonly string[];
  readonly fromHistory?: (ctx: Context) => boolean;
};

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

export const gapOrders = (ctx: Context): (FactOrder | AskOrder)[] => {
  const facts = GAPS.flatMap((gap): FactOrder[] => {
    const rows = ctx.facts.filter((f) => gap.keys.includes(f.key));
    const answer = latest(ctx.questions.filter((q) => q.body === gap.body).flatMap((q) => q.answers.map((a) => ({ ...a, questionId: q.id }))));
    const fact = latest(rows);
    if (!answer || (fact && answer.createdAt <= fact.createdAt)) return [];
    return [{ duty: "fact", key: gap.key, questionId: answer.questionId, question: gap.body, answer: answer.body, command: "bun scripts/routine.ts fact --file <path>" }];
  });
  if (ctx.questions.some((q) => q.answers.length === 0)) return facts;
  const gap = GAPS.find((g) => !known(ctx, g) && !facts.some((f) => f.key === g.key));
  return gap ? [...facts, { duty: "ask", key: gap.key, body: gap.body, options: gap.options, command: "bun scripts/routine.ts gaps" }] : facts;
};

export const dueOrders = (ctx: Context, clock: Clock, timeZone: string): Order[] => {
  const settings = weekSettings(ctx);
  return [...reviewsDue(ctx, clock), weeklyDue(ctx, clock, settings), nudgeDue(ctx, clock, settings, timeZone), ...gapOrders(ctx)].filter((o) => o !== null);
};
