import { mergeHistory, parseBackup, sessionKey } from "../src/app/backup.ts";
import { calendarDate } from "../src/engine/dates.ts";
import type { CalendarDate, LoggedSession } from "../src/engine/types.ts";
import type { Reply, SignedIn } from "./app.ts";

/**
 * Every session and all its sets in one statement, so a sync lands whole or not at all. A session whose
 * client_key is stored already is skipped with its sets; the database dedupes on the key's SHA-256, which it
 * sets itself, as the key can be too long to index. Sessions go in in request order, so seq (the insertion
 * order) keeps same-date sessions in the order the engine saw them.
 */
const INSERT_SESSIONS = `
  with incoming as (
    select * from rows from (jsonb_to_recordset($1::jsonb) as (client_key text, date date, letter text, tags text[], sets jsonb))
      with ordinality as s(client_key, date, letter, tags, sets, ordinality)
  ),
  inserted as (
    insert into sessions (client_key, date, label, letter, tags, source)
    select client_key, date, letter, letter, tags, 'sync' from incoming order by ordinality
    on conflict (client_key_sha256) do nothing
    returning id, client_key
  ),
  sets as (
    insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, reps, rir)
    select inserted.id, x.exercise_order, x.exercise_id, x.exercise_id, x.set_no, x.weight, x.reps, x.rir
    from inserted
    join incoming on incoming.client_key = inserted.client_key
    cross join jsonb_to_recordset(incoming.sets) as x(exercise_order integer, exercise_id text, set_no integer, weight numeric, reps integer, rir integer)
  )
  select count(*)::int as inserted from inserted`;

/** The calendar date in UTC+14, the zone furthest ahead, so no lifter's local today is after it. */
const latestToday = (now: Date): CalendarDate => calendarDate(new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10));

export const MAX_INTEGER = 2 ** 31 - 1;
/** Postgres text cannot hold U+0000, and a lone surrogate cannot reach it through JSON. */
export const unstorableText = (s: string): boolean => s.includes("\0") || /\p{Cs}/u.test(s);

/**
 * parseBackup accepts a few values that Postgres cannot store. Refusing them here, in parseBackup's words,
 * keeps one such session from failing the whole sync with a database error.
 */
const unstorable = (sessions: readonly LoggedSession[]): string | null => {
  for (const [i, { date, exercises }] of sessions.entries()) {
    for (const [j, { exerciseId, sets }] of exercises.entries()) {
      const where = `session ${i + 1} (${date}), exercise`;
      if (unstorableText(exerciseId)) return `${where} ${j + 1}: exerciseId has a character the database cannot store`;
      const k = sets.findIndex((set) => set.reps > MAX_INTEGER);
      if (k >= 0) return `${where} "${exerciseId}", set ${k + 1}: reps must be at most ${MAX_INTEGER}, got ${sets[k]!.reps}`;
    }
  }
  return null;
};

/** The app logs exercise ids, not names, so a synced set stores the id in both columns. */
const toRow = (session: LoggedSession) => ({
  client_key: sessionKey(session),
  date: session.date,
  letter: session.letter,
  tags: session.tags,
  sets: session.exercises.flatMap((exercise, i) => exercise.sets.map((set, j) => ({ exercise_order: i + 1, exercise_id: exercise.exerciseId, set_no: j + 1, ...set }))),
});

export const syncSessions = async (ctx: SignedIn): Promise<Reply> => {
  const parsed = parseBackup(ctx.body, latestToday(ctx.now));
  if (!parsed.ok) return { status: 400, body: { error: parsed.error } };
  const { sessions } = parsed.backup;
  const problem = unstorable(sessions);
  if (problem) return { status: 400, body: { error: problem } };
  const rows = mergeHistory([], sessions).added.map(toRow);
  const [result] = await ctx.db.query(INSERT_SESSIONS, [JSON.stringify(rows)]);
  const inserted = Number(result?.inserted ?? 0);
  return { status: 200, body: { inserted, duplicates: sessions.length - inserted } };
};
