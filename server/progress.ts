import type { Reply, SignedIn } from "./app.ts";
import type { Query } from "./db.ts";
import { iso, LATEST_ACTIVE, snapshot } from "./trainer.ts";

// What the app's Progress screen reads from the server. Each query selects one JSON `value`, built in SQL like
// server/trainer.ts, newest first, with a row limit and every text capped, so one huge row cannot blow up the reply.

const MAX_TEXT = 2000;

/**
 * A revision's history, without its plan: the screen shows why the plan changed, not the plan. The current plan is
 * always sent, even when 30 newer revisions push it out, and `current` marks it as GET /api/trainer/feed picks it.
 */
const REVISIONS: Query = {
  text: `
    with current_plan as (select id from (${LATEST_ACTIVE}) a)
    select coalesce(json_agg(json_build_object('id', r.id, 'author', r.author, 'status', r.status, 'reason', left(r.reason, ${MAX_TEXT}),
      'effectiveWeek', r.effective_week, 'createdAt', ${iso("r.created_at")}, 'basedOn', r.based_on,
      'current', r.id in (select id from current_plan)) order by r.created_at desc, r.id desc), '[]') as value
    from plan_revisions r
    where r.id in (select id from plan_revisions order by created_at desc, id desc limit 30) or r.id in (select id from current_plan)`,
};

const WEEK_NOTES: Query = {
  text: `
    select coalesce(json_agg(json_build_object('id', n.id, 'author', n.author, 'weekStart', n.week_start, 'body', left(n.body, ${MAX_TEXT}),
      'createdAt', ${iso("n.created_at")}) order by n.created_at desc, n.id desc), '[]') as value
    from (select id, author, week_start, body, created_at from session_notes where kind = 'week' order by created_at desc, id desc limit 30) n`,
};

/**
 * A numeric column can hold a value float8 cannot, such as 1e400 or 1e-400, and casting it would fail the whole reply.
 * Sleep is rounded to hundredths, and a bodyweight outside 1-1000 kg is sent as null.
 */
const CHECKINS: Query = {
  text: `
    select coalesce(json_agg(json_build_object('date', c.date, 'sleepHours', c.sleep, 'bodyweightKg', c.weight)
      order by c.date desc, c.created_at desc, c.id desc), '[]') as value
    from (
      select id, date, created_at, sleep, weight from checkins,
        lateral (select round(sleep_hours, 2)::float8 as sleep,
          case when bodyweight_kg >= 1 and bodyweight_kg < 1000 then bodyweight_kg::float8 end as weight) v
      where sleep is not null or weight is not null
      order by date desc, created_at desc, id desc limit 90
    ) c`,
};

/**
 * GET /api/progress: the latest 30 plan revisions plus the current plan when older, the latest 30 week notes and the
 * latest 90 check-ins with sleep or bodyweight.
 */
export const progress = async ({ db }: SignedIn): Promise<Reply> => ({
  status: 200,
  body: await snapshot(db, { revisions: REVISIONS, weekNotes: WEEK_NOTES, checkins: CHECKINS }),
});
