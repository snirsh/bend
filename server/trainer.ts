import { bad, object, ParseError, text } from "../src/engine/validate.ts";
import type { Reply, SignedIn } from "./app.ts";
import type { Db, Query } from "./db.ts";

// The trainer's read model, shared by GET /api/trainer/feed and `bun scripts/trainer.ts context`. Each query selects
// one JSON `value`, built in SQL, so PGlite and Neon return the same shape.

/** Like Date.toISOString, whatever the session's TimeZone: json_build_object would render a timestamptz in it. */
export const iso = (column: string): string => `to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const revision = (r: string) =>
  `json_build_object('id', ${r}.id, 'author', ${r}.author, 'status', ${r}.status, 'reason', ${r}.reason, 'basedOn', ${r}.based_on,
    'effectiveWeek', ${r}.effective_week, 'trainingDays', ${r}.training_days, 'slotsPerWeek', ${r}.slots_per_week, 'plan', ${r}.plan,
    'createdAt', ${iso(`${r}.created_at`)})`;

/** The current plan is the latest active row (db/migrations/0001_init.sql). */
export const LATEST_ACTIVE = "select * from plan_revisions where status = 'active' order by created_at desc, id desc limit 1";

const ACTIVE_PLAN: Query = { text: `select (select ${revision("r")} from (${LATEST_ACTIVE}) r) as value` };

/**
 * Proposals newer than the current plan, oldest first, less those some active row is based on and those whose
 * approval question was last answered 'reject'. An accepted proposal stays pending until it is activated. Each one
 * carries its latest approval question and the latest answer ('accept', or null for none): an answered question leaves
 * openQuestions, and Snir still needs its id to withdraw an acceptance with 'reject'.
 */
const PENDING_PROPOSALS: Query = {
  text: `
    with verdicts as (
      select distinct on (q.proposal_id) q.proposal_id, a.body
      from trainer_answers a join trainer_questions q on q.id = a.question_id
      where q.proposal_id is not null
      order by q.proposal_id, a.created_at desc, a.id desc
    )
    select coalesce(json_agg(${revision("r")}::jsonb || jsonb_build_object('questionId', (
      select q.id from trainer_questions q where q.proposal_id = r.id order by q.created_at desc, q.id desc limit 1
    ), 'verdict', v.body) order by r.created_at, r.id), '[]') as value
    from plan_revisions r left join verdicts v on v.proposal_id = r.id
    where r.status = 'proposed'
      and r.created_at > coalesce((select created_at from (${LATEST_ACTIVE}) active), '-infinity')
      and not exists (select 1 from plan_revisions a where a.status = 'active' and a.based_on = r.id)
      and v.body is distinct from 'reject'`,
};

/** A plan-approval question carries its proposal, which may no longer be pending, so Snir sees what he answers. */
const QUESTION = `json_build_object('id', q.id, 'kind', case when q.proposal_id is null then 'question' else 'plan-approval' end,
  'proposalId', q.proposal_id, 'proposal', (select ${revision("p")} from plan_revisions p where p.id = q.proposal_id),
  'body', q.body, 'options', q.options, 'context', q.context, 'createdAt', ${iso("q.created_at")},
  'answers', coalesce((
    select json_agg(json_build_object('id', a.id, 'body', a.body, 'createdAt', ${iso("a.created_at")}) order by a.created_at, a.id)
    from trainer_answers a where a.question_id = q.id
  ), '[]'))`;

/** Every open question, plus those asked or answered at or after `since` (an ISO timestamp, or null for none), oldest first. */
const questions = (since: string | null): Query => ({
  text: `
    select coalesce(json_agg(${QUESTION} order by q.created_at, q.id), '[]') as value
    from trainer_questions q
    where not exists (select 1 from trainer_answers a where a.question_id = q.id) or q.created_at >= $1::timestamptz
      or exists (select 1 from trainer_answers a where a.question_id = q.id and a.created_at >= $1::timestamptz)`,
  params: [since],
});

// A note on a session that names no letter has the session's, so notes written before the CLI copied it still match a
// workout. A history session without a rotation letter gives null.
const NOTE = `json_build_object('id', n.id, 'author', n.author, 'kind', n.kind, 'sessionId', n.session_id,
  'letter', coalesce(n.letter, (select s.letter from sessions s where s.id = n.session_id)),
  'weekStart', n.week_start, 'body', n.body, 'revisionId', n.revision_id, 'createdAt', ${iso("n.created_at")})`;

const LATEST_NOTES: Query = {
  text: `select coalesce(json_agg(${NOTE} order by n.created_at desc, n.id desc), '[]') as value
    from (select * from session_notes order by created_at desc, id desc limit 20) n`,
};

const notesSince = (since: string): Query => ({
  text: `select coalesce(json_agg(${NOTE} order by n.created_at, n.id), '[]') as value from session_notes n where n.created_at >= $1::timestamptz`,
  params: [since],
});

/** Sessions dated on or after `since` (YYYY-MM-DD), in date order, each with its sets. */
const sessionsSince = (since: string): Query => ({
  text: `
    select coalesce(json_agg(json_build_object(
      'id', s.id, 'seq', s.seq, 'date', s.date, 'label', s.label, 'letter', s.letter, 'source', s.source, 'tags', s.tags,
      'recovery', s.recovery, 'note', s.note,
      'sets', coalesce((
        select json_agg(json_build_object(
          'exerciseOrder', x.exercise_order, 'exerciseId', x.exercise_id, 'exerciseName', x.exercise_name, 'setNo', x.set_no,
          'weight', x.weight::float8, 'weightBasis', x.weight_basis, 'reps', x.reps, 'rir', x.rir, 'done', x.done
        ) order by x.exercise_order, x.set_no)
        from session_sets x where x.session_id = s.id
      ), '[]')
    ) order by s.date, s.seq), '[]') as value
    from sessions s where s.date >= $1::date`,
  params: [since],
});

/** The current row of each fact: its latest. */
const FACTS: Query = {
  text: `
    select coalesce(json_agg(json_build_object('key', f.key, 'value', f.value, 'status', f.status, 'source', f.source,
      'asOf', f.as_of, 'createdAt', ${iso("f.created_at")}) order by f.key), '[]') as value
    from (select distinct on (key) * from profile_facts order by key, created_at desc, id desc) f`,
};

const CHECKINS: Query = {
  text: `
    select coalesce(json_agg(json_build_object('date', c.date, 'sleepHours', round(c.sleep_hours, 2)::float8,
      'bodyweightKg', case when c.bodyweight_kg >= 1 and c.bodyweight_kg < 1000 then c.bodyweight_kg::float8 end)
      order by c.date desc, c.created_at desc, c.id desc), '[]') as value
    from (select * from checkins order by date desc, created_at desc, id desc limit 30) c`,
};

/** Runs the named queries in one snapshot and returns each one's `value` under its name. */
export const snapshot = async <K extends string>(db: Db, queries: Readonly<Record<K, Query>>): Promise<Record<K, unknown>> => {
  const names = Object.keys(queries) as K[];
  const results = await db.readOnlySnapshot(names.map((name) => queries[name]));
  return Object.fromEntries(names.map((name, i) => [name, results[i]![0]!.value])) as Record<K, unknown>;
};

export const trainerContext = (db: Db, since: Date) => {
  const at = since.toISOString();
  return snapshot(db, {
    activePlan: ACTIVE_PLAN,
    pendingProposals: PENDING_PROPOSALS,
    sessions: sessionsSince(at.slice(0, 10)),
    questions: questions(at),
    facts: FACTS,
    notes: notesSince(at),
    checkins: CHECKINS,
  });
};

export const trainerFeed = async ({ db }: SignedIn): Promise<Reply> => ({
  status: 200,
  body: await snapshot(db, { activePlan: ACTIVE_PLAN, pendingProposals: PENDING_PROPOSALS, notes: LATEST_NOTES, openQuestions: questions(null) }),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Checked before any query: Postgres would refuse a malformed uuid with an error, not an empty result. */
export const uuid = (v: unknown, path: string): string => (typeof v === "string" && UUID.test(v) ? v : bad(path, `must be a UUID, got ${JSON.stringify(v)}`));
const MAX_ANSWER = 2000;
/** db/migrations/0002_trainer_gate.sql refuses any other answer to a plan-approval question. */
const APPROVAL_ANSWERS: readonly string[] = ["accept", "reject"];

const parseAnswer = (raw: string): { readonly questionId: string; readonly body: string } => {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return bad("", "send a JSON object with questionId and body");
  }
  const o = object(value, "", ["questionId", "body"]);
  const questionId = uuid(o.questionId, "questionId");
  const body = text(o.body, "body").trim();
  if (body.length > MAX_ANSWER) bad("body", `must be at most ${MAX_ANSWER} characters`);
  return { questionId, body };
};

/** Stores Snir's answer. Accepting a proposal is only this answer: bend_app cannot write plan_revisions. */
export const answerQuestion = async ({ db, body }: SignedIn): Promise<Reply> => {
  let answer: ReturnType<typeof parseAnswer>;
  try {
    answer = parseAnswer(body);
  } catch (e) {
    if (e instanceof ParseError) return { status: 400, body: { error: e.message } };
    throw e;
  }
  const [question] = await db.query("select proposal_id is not null as approval from trainer_questions where id = $1", [answer.questionId]);
  if (!question) return { status: 404, body: { error: "no such question" } };
  if (question.approval === true && !APPROVAL_ANSWERS.includes(answer.body)) {
    return { status: 400, body: { error: "body: this question approves a plan; answer accept or reject" } };
  }
  const [stored] = await db.query(
    `insert into trainer_answers (question_id, body) values ($1, $2) returning id::text as id, question_id::text as "questionId", ${iso("created_at")} as "createdAt"`,
    [answer.questionId, answer.body],
  );
  return { status: 200, body: stored };
};
