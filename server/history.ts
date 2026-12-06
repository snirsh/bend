import type { Reply, SignedIn } from "./app.ts";
import type { Query } from "./db.ts";
import { snapshot } from "./trainer.ts";

// GET /api/sessions: every stored session, oldest first by seq, a page at a time, so the app can rebuild its history on a new
// device and fetch only what is new after that. The app is single-lifter, so every session belongs to whoever is signed in.
// The query runs in a read-only snapshot, builds its JSON in SQL like server/progress.ts, and bounds every row it sends.

export const MAX_LIMIT = 200;
/** A session with more sets than this is sent with `sets: null`: no workout logs that many, and the app drops it. */
const MAX_SETS = 200;
/** A longer exercise id is no catalog id: it is sent as null, and the app drops its sets. */
const MAX_ID = 200;
const MAX_TEXT = 200;
/** The largest cursor a JSON number carries exactly. */
const MAX_AFTER = Number.MAX_SAFE_INTEGER;

/**
 * Sets in their logged order. A numeric weight that float8 cannot hold, such as 1e400 or 1e-400, would fail the whole reply,
 * so a weight outside 1e-6 to 1e6 kg is sent as null.
 */
const SETS = `
  case when (select count(*) from session_sets x where x.session_id = s.id) > ${MAX_SETS} then null else coalesce((
    select json_agg(json_build_object(
      'exerciseOrder', x.exercise_order,
      'exerciseId', case when length(x.exercise_id) <= ${MAX_ID} then x.exercise_id end,
      'exerciseName', left(x.exercise_name, ${MAX_TEXT}),
      'setNo', x.set_no,
      'weight', case when x.weight >= 1e-6 and x.weight <= 1e6 then x.weight::float8 end,
      'weightBasis', x.weight_basis, 'reps', x.reps, 'rir', x.rir, 'done', x.done
    ) order by x.exercise_order, x.set_no)
    from session_sets x where x.session_id = s.id
  ), '[]') end`;

/** One more session than asked for, so the reply knows whether another page follows. */
const page = (after: number, limit: number): Query => ({
  text: `
    select coalesce(json_agg(json_build_object(
      'seq', s.seq, 'date', s.date, 'label', left(s.label, ${MAX_TEXT}), 'letter', s.letter, 'source', s.source, 'tags', s.tags,
      'sets', ${SETS}
    ) order by s.seq), '[]') as value
    from (select id, seq, date, label, letter, source, tags from sessions where seq > $1::bigint order by seq limit $2::int) s`,
  params: [after, limit + 1],
});

const DIGITS = /^(0|[1-9][0-9]{0,15})$/;

type Paging = { readonly after: number; readonly limit: number };

/** `after` defaults to 0 and `limit` to MAX_LIMIT. Any other key, a repeated key or a value out of range is an error. */
const paging = (url: URL): Paging | string => {
  const keys = [...url.searchParams.keys()];
  const unknown = keys.find((key) => key !== "after" && key !== "limit");
  if (unknown !== undefined) return `unknown parameter ${JSON.stringify(unknown.slice(0, 40))}`;
  if (new Set(keys).size !== keys.length) return "each parameter may be given once";
  const read = (key: string, min: number, max: number, fallback: number): number | string => {
    const raw = url.searchParams.get(key);
    if (raw === null) return fallback;
    const n = DIGITS.test(raw) ? Number(raw) : Number.NaN;
    return n >= min && n <= max ? n : `${key} must be a whole number from ${min} to ${max}`;
  };
  const after = read("after", 0, MAX_AFTER, 0);
  const limit = read("limit", 1, MAX_LIMIT, MAX_LIMIT);
  if (typeof after === "string") return after;
  if (typeof limit === "string") return limit;
  return { after, limit };
};

/**
 * `?after=<seq>&limit=<n>`: up to `limit` sessions with a seq above `after`, in seq order (the insertion order). `next` is the
 * seq to ask after for the following page, or null when this page is the last.
 */
export const sessionHistory = async ({ db, request }: SignedIn): Promise<Reply> => {
  const asked = paging(new URL(request.url));
  if (typeof asked === "string") return { status: 400, body: { error: asked } };
  const { rows } = await snapshot(db, { rows: page(asked.after, asked.limit) });
  const all: readonly unknown[] = Array.isArray(rows) ? rows : [];
  const sessions = all.slice(0, asked.limit);
  const last = sessions.at(-1);
  const next = all.length > asked.limit && typeof last === "object" && last !== null && "seq" in last ? last.seq : null;
  return { status: 200, body: { sessions, next } };
};
