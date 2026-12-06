import type { Reply, SignedIn } from "./app.ts";
import type { Query } from "./db.ts";
import { snapshot } from "./trainer.ts";

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);

// GET /api/sessions: every stored session, oldest first by seq, a page at a time, so the app can rebuild its history on a new
// device and fetch only what is new after that. The app is single-lifter, so every session belongs to whoever is signed in.
// The query runs in a read-only snapshot and builds its JSON in SQL like server/progress.ts.
//
// An app session is sent as its client_key: sessionKey() from src/app/backup.ts, the compact JSON of the whole session that
// POST /api/sessions stored with it ([date, letter, [[exerciseId, [[weight, reps, rir], ...]], ...], tags]). It holds every
// value exactly as sent and needs no join. It goes into the reply as JSON, not as a string, so nothing in it is escaped
// twice: the reply carries about the key's own size, which is smaller than the request that carried it, so every session
// the server took comes back whole. A key that is not JSON, which only a row written by hand can have, is sent as null
// rather than failing the read (pg_input_is_valid, Postgres 16 and later).
//
// A spreadsheet row (source import_xlsx) has no key. It is sent with `sheet`, read from its session_sets: its date, its
// letter or null, and each exercise in exercise_order with its done sets in set_no order as [weight, reps], the weight as
// numeric text so it arrives exactly as stored. A set with no weight or reps, or not done, is left out, and so is an
// exercise left with no sets. The app shows it as history and never prescribes from it.

export const MAX_LIMIT = 200;
/** A page stops before the key or sheet that takes it past this many bytes, but always holds one row. */
export const MAX_PAGE_BYTES = 1_000_000;
/** The largest cursor a JSON number carries exactly. */
const MAX_AFTER = Number.MAX_SAFE_INTEGER;

/**
 * Up to `limit` rows after `after` in seq order, stopping before the key that takes the page past MAX_PAGE_BYTES, and
 * whether more follow. It reads one more row than it may send, to know.
 */
const page = (after: number, limit: number): Query => ({
  text: `
    with candidates as (
      select seq, source,
        case when source = 'import_xlsx' or not pg_input_is_valid(client_key, 'json') then null else client_key::json end as key,
        case when source = 'import_xlsx' then json_build_object(
          'date', date,
          'letter', letter,
          'exercises', coalesce((
            select json_agg(json_build_object('exerciseId', exercise_id, 'name', exercise_name, 'sets', sets) order by exercise_order, exercise_name, exercise_id)
            from (
              select exercise_order, exercise_id, exercise_name, json_agg(json_build_array(weight::text, reps) order by set_no) as sets
              from session_sets
              where session_id = sessions.id and done and weight is not null and reps is not null
              group by exercise_order, exercise_id, exercise_name
            ) as exercise
          ), '[]')
        ) end as sheet
      from sessions where seq > $1::bigint order by seq limit $2::int + 1
    ),
    sized as (
      select seq, source, key, sheet, row_number() over (order by seq) as n,
        sum(coalesce(octet_length(key::text), 0) + coalesce(octet_length(sheet::text), 0)) over (order by seq) as bytes
      from candidates
    ),
    kept as (select seq, source, key, sheet from sized where n <= $2::int and (n = 1 or bytes <= ${MAX_PAGE_BYTES}))
    select json_build_object(
      'sessions', coalesce((
        select json_agg(case when source = 'import_xlsx'
          then json_build_object('seq', seq, 'source', source, 'key', key, 'sheet', sheet)
          else json_build_object('seq', seq, 'source', source, 'key', key) end order by seq)
        from kept
      ), '[]'),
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
 * `?after=<seq>&limit=<n>`: `{ sessions, next }`, up to `limit` rows `{ seq, source, key }` with a seq above `after`, in seq
 * order (the insertion order), fewer when their keys and sheets would pass MAX_PAGE_BYTES. `key` is the session's client key
 * as JSON, or null for a spreadsheet row, which also carries `sheet`. `next` is the seq to ask after for the following page,
 * or null when this page is the last.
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
