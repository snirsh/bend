import type { Reply, SignedIn } from "./app.ts";
import type { Query } from "./db.ts";
import { snapshot } from "./trainer.ts";

// GET /api/sessions/spreadsheet: the spreadsheet history (sessions with source import_xlsx) for the app's Progress screen to
// show. It is read-only and apart from GET /api/sessions, which the app reads before it sends a workout, so this history
// never adds to that read. One answer holds every spreadsheet session up to MAX_SHEETS sessions and MAX_SHEET_BYTES bytes,
// oldest first by seq, and says when it stopped short.
//
// Each session is its seq, date, letter or null, and each exercise in exercise_order with its done sets in set_no order as
// [weight, reps], the weight as numeric text so it arrives exactly as stored, and `bases`, each of those sets' weight_basis in
// the same order ('combined', 'per_hand' or null, which the import leaves on a dumbbell weight it could not tell). `bases` is
// a key of its own, so an app that reads only `sets` reads the answer as before. A set that is not done or has no weight or
// reps is left out, and so is an exercise left with no sets. The app shows it as history and takes each move's last weight
// as the start weight of a move it never logged (sheetSeed), never a dumbbell weight not marked combined.

export const MAX_SHEETS = 500;
export const MAX_SHEET_BYTES = 1_000_000;

const SHEETS: Query = {
  text: `
    with sheets as (
      select seq, json_build_object(
        'seq', seq,
        'date', date,
        'letter', letter,
        'exercises', coalesce((
          select json_agg(json_build_object('exerciseId', exercise_id, 'name', exercise_name, 'sets', sets, 'bases', bases) order by exercise_order, exercise_name, exercise_id)
          from (
            select exercise_order, exercise_id, exercise_name, json_agg(json_build_array(weight::text, reps) order by set_no) as sets,
              json_agg(weight_basis order by set_no) as bases
            from session_sets
            where session_id = sessions.id and done and weight is not null and reps is not null
            group by exercise_order, exercise_id, exercise_name
          ) as exercise
        ), '[]')
      ) as sheet
      from sessions where source = 'import_xlsx' order by seq limit ${MAX_SHEETS + 1}
    ),
    sized as (select seq, sheet, row_number() over (order by seq) as n, sum(octet_length(sheet::text)) over (order by seq) as bytes from sheets),
    kept as (select seq, sheet from sized where n <= ${MAX_SHEETS} and bytes <= ${MAX_SHEET_BYTES})
    select json_build_object(
      'sessions', coalesce((select json_agg(sheet order by seq) from kept), '[]'),
      'truncated', (select count(*) from sheets) > (select count(*) from kept)
    ) as value`,
};

/** `{ sessions, truncated }`: the spreadsheet sessions that fit, and whether any were left out. It takes no parameters. */
export const spreadsheetHistory = async ({ db, request }: SignedIn): Promise<Reply> => {
  if (new URL(request.url).search !== "") return { status: 400, body: { error: "this route takes no parameters" } };
  const { sheets } = await snapshot(db, { sheets: SHEETS });
  return { status: 200, body: sheets };
};
