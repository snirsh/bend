import type { Reply, SignedIn } from "./app.ts";
import type { Query } from "./db.ts";
import { snapshot } from "./trainer.ts";

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

// GET /api/sessions: every stored session, oldest first by seq, a page at a time, so the app can rebuild its history on a new
// device and fetch only what is new after that. The app is single-lifter, so every session belongs to whoever is signed in.
// The query runs in a read-only snapshot, builds its JSON in SQL like server/progress.ts, and bounds every row it sends.

export const MAX_LIMIT = 200;
/** A page stops adding sessions past this many bytes of JSON, but always holds one. */
export const MAX_PAGE_BYTES = 1_000_000;
/**
 * A session bigger than this as JSON is sent as a marker, `tooLarge: true` with no sets, so a page stays well under the
 * platform's 4.5 MB reply limit and the app moves past it. Only a session no workout produces is that big.
 */
export const MAX_SESSION_BYTES = 1_000_000;
const MAX_SETS = 200;
/** The only tag is rough-night, but nothing stops it repeating, so a spreadsheet session with more is past a bound. */
const MAX_TAGS = 10;
const MAX_ID = 200;
const MAX_TEXT = 200;
/** The largest cursor a JSON number carries exactly. */
const MAX_AFTER = Number.MAX_SAFE_INTEGER;

/** A spreadsheet session past a size bound: more than MAX_SETS sets or MAX_TAGS tags, or an exercise id over MAX_ID. */
const SHEET_TOO_BIG = `s.source = 'import_xlsx' and (cardinality(s.tags) > ${MAX_TAGS}
  or (select count(*) from session_sets x where x.session_id = s.id) > ${MAX_SETS}
  or exists (select 1 from session_sets x where x.session_id = s.id and length(x.exercise_id) > ${MAX_ID}))`;

/**
 * A session's sets in their logged order, or null for a spreadsheet session past a size bound (SHEET_TOO_BIG), which is sent
 * with no tags either. Weights go as numeric text, so every value POST /api/sessions took reads back exactly, and no value
 * can fail a cast. A session is sent whole or not at all, never cut down, so a synced session never comes back different.
 * The one case where a session POST took does not come back is one too big for a reply (MAX_SESSION_BYTES).
 */
const SETS = `
  case when ${SHEET_TOO_BIG} then null else coalesce((
    select json_agg(json_build_object(
      'exerciseOrder', x.exercise_order, 'exerciseId', x.exercise_id, 'exerciseName', left(x.exercise_name, ${MAX_TEXT}),
      'setNo', x.set_no, 'weight', x.weight::text, 'weightBasis', x.weight_basis, 'reps', x.reps, 'rir', x.rir, 'done', x.done
    ) order by x.exercise_order, x.set_no)
    from session_sets x where x.session_id = s.id
  ), '[]') end`;

/**
 * Up to `limit` sessions after `after` in seq order, each one past MAX_SESSION_BYTES as a marker, stopping before the one
 * that takes the page past MAX_PAGE_BYTES, and whether more follow. It reads one more session than it may send, to know.
 */
const page = (after: number, limit: number): Query => ({
  text: `
    with candidates as (
      select s.seq, json_build_object(
        'seq', s.seq, 'date', s.date, 'label', left(s.label, ${MAX_TEXT}), 'letter', s.letter, 'source', s.source,
        'tags', case when ${SHEET_TOO_BIG} then '{}' else s.tags end,
        'sets', ${SETS}
      ) as session
      from (select id, seq, date, label, letter, source, tags from sessions where seq > $1::bigint order by seq limit $2::int + 1) s
    ),
    fitted as (
      select seq, case when octet_length(session::text) > ${MAX_SESSION_BYTES} then json_build_object(
        'seq', seq, 'date', session->'date', 'label', session->'label', 'letter', session->'letter', 'source', session->'source',
        'tags', '[]'::json, 'sets', null, 'tooLarge', true
      ) else session end as session
      from candidates
    ),
    sized as (
      select seq, session, row_number() over (order by seq) as n, sum(octet_length(session::text)) over (order by seq) as bytes
      from fitted
    ),
    kept as (select seq, session from sized where n <= $2::int and (n = 1 or bytes <= ${MAX_PAGE_BYTES}))
    select json_build_object(
      'sessions', coalesce((select json_agg(session order by seq) from kept), '[]'),
      'more', (select count(*) from candidates) > (select count(*) from kept)
    ) as value`,
  params: [after, limit],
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
 * `?after=<seq>&limit=<n>`: up to `limit` sessions with a seq above `after`, in seq order (the insertion order), fewer when
 * they would pass MAX_PAGE_BYTES. `next` is the seq to ask after for the following page, or null when this page is the last.
 */
export const sessionHistory = async ({ db, request }: SignedIn): Promise<Reply> => {
  const asked = paging(new URL(request.url));
  if (typeof asked === "string") return { status: 400, body: { error: asked } };
  const { page: read } = await snapshot(db, { page: page(asked.after, asked.limit) });
  const sessions: readonly unknown[] = isRecord(read) && Array.isArray(read.sessions) ? read.sessions : [];
  const last = sessions.at(-1);
  const next = isRecord(read) && read.more === true && isRecord(last) ? last.seq : null;
  return { status: 200, body: { sessions, next } };
};
