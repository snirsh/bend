# bend

Personal gym progressive web app.

Rotating full-body A/B/C sessions (~45 min) built from antagonist supersets.

```sh
bun install
bun test
bun run typecheck
```

## Engine

`nextSession(history, plan, today)` in `src/engine` is a pure function. It returns the prescription for the next session. `today` is a `CalendarDate` (`calendarDate("2026-11-24")`, years 1900–9999), and the engine never reads the clock.

`prescribeDay(history, plan, today, letter)` prescribes any letter by the same rules, so session C gets the mode, sets and weights it would get as the next session. `nextSession` is `prescribeDay` with the next letter.

**Logged history.** `nextSession` checks the history first and throws a `RangeError` naming the session date and exercise id when:

- an exercise is logged with zero sets.
- a weight is not a finite number above 0. Weight is external load in kg. Bodyweight moves are out of scope for now.
- reps is not an integer ≥ 0.
- RIR is not an integer from 0 to 10.

**Letter.** The next letter follows the latest logged session, A → B → C → A, and starts at A with no history. Gaps never reset the rotation. Sessions on the same date keep their order in the input array, so the last one listed counts as the latest.

**Mode.** The gap is the number of calendar days since the last session.

| Gap  | Mode   | Sets            | Weight                                               |
| ---- | ------ | --------------- | ---------------------------------------------------- |
| 0–6  | normal | plan            | progression                                          |
| 7–13 | deload | plan − 1, min 1 | 90%, rounded down to the increment                   |
| ≥ 14 | bridge | min(2, plan)    | compounds 80% at RPE 5, isolations 90%, rounded down |

A bridge lasts 14 days from the first session after the gap, and a return inside that window stays in bridge mode. In bridge mode, `plan.bridgeSwaps` applies (Romanian deadlift → leg curl). A new gap of 14 days or more restarts the bridge. Modes come from dates and are never stored.

**Double progression, per exercise.** Only normal sessions without a `rough-night` tag count.

- Every set at or above the range top with RIR ≤ 2: add one increment and aim for the range bottom.
- Any set below the range bottom: miss. Hold the first time. Step down one increment on the second miss in a row.
- Otherwise: hold, and aim one rep past the weakest set.
- Rough-night, deload and bridge sessions neither extend nor reset a miss streak.
- A lighter prescription (step-down, deload, bridge) never goes below one increment. If the weight was already lighter than that, it holds.
- An exercise that was never logged gets `weight: null`, so the lifter picks a starting weight.

**Increments** (`INCREMENTS_KG`): barbell 2.5, smith 2.5, dumbbell 2, cable 2.5, machine 2.5.

`src/plan/plan.ts` holds the move catalog and PPL days. The A/B/C split and the superset pairs are still open (`TODO`).

## App

The app is a Vite + Preact (React compat) PWA in `src/app`. It works offline from IndexedDB. Beyond its own files, it calls only its own `/api`, for the sign-in check, the passkey ceremonies, session sync, the trainer's notes and the Progress review below. The colours, type sizes and screen patterns are in [the design system](docs/design-system.md).

```sh
bun install
bun run dev        # http://localhost:47311
bun run build      # dist/, with dist/sw.js listing every built file
bun run preview    # serves dist/ on http://localhost:47310
bun run size       # fails when dist/ breaks docs/perf-budget.md
PORT=47320 bun run e2e  # PORT moves preview and Playwright; DEV_PORT moves dev
bun run e2e        # Playwright: workout flows against vite dev; production-header and no-fixture checks against the preview build
```

`bun test` runs only `tests/` (see `bunfig.toml`). The Playwright specs in `e2e/` need a fresh `bun run build`. `PROOF=1 bun run e2e e2e/proof.spec.ts` also writes screenshots, a video and the INP measurement outside the repo, `e2e/proof-week.spec.ts` does the same for This Week and sign-in, `e2e/proof-sync.spec.ts` for trainer notes, RIR and sync, `e2e/proof-progress.spec.ts` for Progress, and `e2e/proof-preview.spec.ts` for the workout preview and session history. `e2e/proof-progress-inp.spec.ts` measures the INP of the Progress tap on the production build, and `e2e/proof-preview-inp.spec.ts` the slot and session taps.

**This Week.** The app opens on This Week, unless a workout has sets logged today: that workout resumes, so a reload mid-set lands on the set. This Week shows the week, Sunday to Saturday, as slots: the sessions done this week first, then the rest of the A/B/C rotation. Under them, the Today card says whether today is a training day, a rest day or done, and lists the next session's moves with their sets and reps, as its preview lists them. Its Start workout opens the next session. Before the first set, and on the finished screen, the back control returns to This Week. Once a set is logged, the way out is Finish early. Import keeps you on the screen you were on.

**Workout preview.** Each slot on This Week opens a read-only preview of its session (`src/app/ui/Preview.tsx`, `src/app/preview.ts`). It lists each move as the workout would prescribe it today with `prescribeDay`: sets × rep range, then the target weight, or Pick a starting weight for a move never logged, with the same Cues and trainer notes as the workout. A deload or a bridge shows in the bar and under the title. It comes from the history in IndexedDB, so it works offline and signed out. Only the next session can start from it, by This Week's rule (`todaysStart`): Start this workout on a training day with nothing logged yet, and Start this workout anyway on any other day. A plan day with no exercises yet says so and offers no start. Back returns to This Week with focus on the slot.

**The weekly rule** lives in `src/plan/week.ts`. `DEFAULT_WEEK` makes Sunday to Thursday training days, with 3 slots and a minimum of 2 sessions. Until the last training day has passed, the first slot still to do is Next on a training day and Open on any other day. After it, the slots up to the minimum that are still to do are Missed and the rest are Optional, so a third session is never missed. The nudge shows when every training day left is needed to reach the minimum and today's workout alone would not reach it. Once the minimum is out of reach, it no longer shows. Today counts as a day left only when it is a training day with nothing logged yet.

**Sign-in.** On load the app asks `GET /api/health` in the background and never waits for the answer. Only `{"db":"ok"}` leads to the next questions: `GET /api/me`, then `GET /api/auth/status` when signed out. Signed out, the app shows Sign in with the passkey, or passkey setup with the setup token when no passkey exists yet. Continue on this device dismisses it until the next page load. Any other answer, a failure, or no answer within 8 seconds keeps the app local. While local, the app asks again when the device comes back online or the app back into view, so an app opened offline at the gym still signs in later. A signed-out answer then offers Sign in from the menu. The setup token goes only in the `x-bend-setup-token` header and is never stored. Signed in, the ⋯ menu has Sign out.

**Sync.** Signed in and online, the app sends finished sessions to `POST /api/sessions` in the background: when it opens or signs in, when a session is finished or a backup imported, and when the device comes back online or the app back into view. It sends only the sessions the server has not acknowledged, in stored order, 25 per request, and keeps the key of each one the server stored in IndexedDB. Nothing waits on it and no error shows. Offline, signed out, or on any failure, the sessions stay on this device and the next of those moments tries again. A resend carries the same keys, so the server stores a session once. Those keys stay on this device, so a reset or an older restore of the server database is not refilled by sync, and the app can still say Synced for sessions the restored database does not have. Sync never changes or removes a stored session. The finished screen says Synced once the server has the session, and Saved on this device until then. A 200 counts only when it is the server's own reply, so a page from a proxy leaves the sessions pending. A 401 signs the app out. Sign in waits for the way back to This Week, so a workout on screen stays where it is, and a 401 while This Week is on screen offers Sign in from the menu. A batch the server refuses (400) stays pending and holds back the sessions after it until the server accepts it.

**History from the server.** Each sync run, signed in and online, first reads `GET /api/sessions` for the sessions stored after the last one this device has read, plus the 50 before it again in case one committed late, 50 a page, and adds the ones it does not have to IndexedDB. Only once it has read every page does it send what is pending. A failed or partial read sends nothing and the next trigger tries both again, and a read held at a session dated a day or two ahead counts as partial, and a 401 on the read signs out as a 401 on a send does. A new device gets the whole history this way, and the engine prescribes from it. Each page is stored, marked synced and its cursor saved in one transaction, and the read comes before the send, so a session the server has is never sent back to it, even a copy that arrived through a backup file. A session synced from the app reads back exactly as it was sent and is not stored twice. On one date, sessions read from the server keep the server's order, then come sessions sent from here but not read back yet, then the ones only this device has. Every sent session is read back later and takes its place, so every device ends in the same order and picks the same next letter. Spreadsheet history is not used by the engine: the device reads past spreadsheet rows and never stores them, so they set no weight, move no rotation and are never sent. A lift whose only history is in the spreadsheet still starts with a weight to pick. Seeding lifts from the spreadsheet is a possible follow-up. An app session is decoded from its key with the backup's own rules, and the key must be exactly the `sessionKey` of what it decodes to, so the stored copy merges with the one on the device that sent it. A key that fails is left out whole, never cut down (`fromKey` in `src/app/history-sync.ts`). A session dated after today is left out, though one dated at most 2 days ahead holds the read until its day comes. A workout in progress keeps the history it started with. New history changes the next prescription. Offline or on any failure the device keeps what it has and the next sync run tries again.

**Trainer notes.** Signed in and online, the app reads `GET /api/trainer/feed` when it signs in and again whenever the device comes back online, keeps the notes in memory only, and shows them while signed in. This Week shows the notes for the next session's letter and the week notes for the current week, newest first, two at most. The workout shows the same card at the end of the page, only when it has notes, so a late answer moves nothing above the set. A note is plain text with its line breaks kept, so markup shows as written. A review tied to a session but not to a letter matches neither, so it does not show yet. A feed that fails or is not there yet leaves "No notes yet.", and a later read that fails keeps the notes already shown for the same sign-in. A new sign-in never shows notes read under the one before.

**Tab bar.** This Week, the preview, Progress and a past session share a bar at the bottom: Today opens This Week, Up next the next session's preview, and History opens Progress (`src/app/ui/TabBar.tsx`). The bar hides during a workout, on the finished screen and on sign-in. [The design system](docs/design-system.md) has the rule for which tab is current.

**Progress.** Progress, beside the day line on This Week, opens a read-only screen, and the back control returns to This Week. Lifts lists every lift logged on this device, the most recently logged first. Picking a lift below the open one keeps its row where it was on screen, as far as the page can scroll back. Near the top of the page the row moves up and stays in view. A session's top set for a lift is its heaviest set, then the one with the most reps, and a set of 0 reps never counts. The selected lift shows its latest top set, the change from the session before, its best top set with the day it was first reached, and a line through its last 12 sessions. Sessions per week counts every session in each of the last 8 weeks, Sunday to Saturday, with this week drawn as in progress and a dashed line at the minimum. Both come from the history in IndexedDB, so they work offline and signed out. Signed in and online, the screen reads `GET /api/progress` when it opens and again when the device comes back online while it is open, and keeps the answer in memory only. Trainer review lists the week notes and plan revisions newest first, under the current plan's reason, which is the revision the server marks current. While the first read under a sign-in is out, it says the review is loading. When that read fails, or cannot run offline, it says the review could not load and tries again when Progress reopens or the device comes back online. It says there is no review yet only after the server answered with none. Signed out, it asks you to sign in from the menu. With no server, or none reachable, it says the review shows once you are signed in and online. Bodyweight and Sleep show only when a check-in carries that value. They are display only, as nothing in the app writes check-ins yet. The review and check-ins sit below the lifts, weeks and sessions, so a late answer moves nothing above them. Once a review has loaded, it stays on screen while a later read is out and after a later read fails, and a new sign-in never shows what was read under the one before.

**Session history.** Sessions on Progress, between Sessions per week and Trainer review, lists every logged session newest first, with its date, letter and set count. Of two sessions on one day, the one stored later is newer. A long list shows the newest 10 until Show all. A row opens the session with every set's weight, reps and RIR (`src/app/ui/SessionDetail.tsx`, `src/app/sessions.ts`). Both are display only and come from the history in IndexedDB, so they work offline and signed out. Back returns to Progress with focus on the row. Opening a session and coming back is the same visit to Progress, so the review is not read again.

**Screen.** The engine prescribes the session from the history in IndexedDB and the device's local date. Sets run in superset order (A1, B1, A2, B2, then straight sets). Weight comes from the prescription, or from the last set logged this session for that exercise. Reps come from the same set last time, or the target. RIR runs from 0 to 5+, and 5+ logs 5, as progression only asks whether RIR is at most 2. It starts at last time's RIR, and an imported RIR above 5 starts at 5+. Log set saves the set and starts the 2:00 rest. Rough night tags the session, and progression does not count it. Finish saves the session and starts the 5:00 cooldown. The workout in progress is saved after every change, so a reload resumes it.

**Movement photos.** Tap the 88 px photo to open Cues & Form. The dialog shows the larger photo and the exercise’s cue and setup. For a related photo, it names the exercise shown. An unmapped exercise gets its initial. To add a photo, put a 512 × 512 WebP in `public/moves/<id>.webp` and register the id in `src/moves/visuals.ts`. The build precaches each photo for offline workouts.

**Movement cues.** `src/app/cues.ts` holds static text for each exercise id: how to set up, two to four key points and one common mistake. The workout shows it in the Cues disclosure under the set's exercise name, collapsed at the start of every set. The exercise name opens a detail view with the equipment, the rep range and the same cues. Outside the dev fixture, the cue card beside the photo shows the first key point. An exercise with no entry shows neither the disclosure nor the detail view. To change a cue, edit its entry in `src/app/cues.ts`. `bun test` checks that every catalog id has one.

**Timers** store absolute end times and recompute on every tick and whenever the page is shown again, so they stay right through a screen lock. A notification at the end appears only when notifications were already allowed, which you can do from the menu.

**Offline.** After the first load, the service worker serves the whole app from its cache. A new build gets a new cache name. When the new worker takes over it keeps the previous cache for one more version, so a page still open on the old build can load its workout sheet, and deletes older ones. A page answers from its own build's cache first. An app that is already open checks for a new worker when it loads and whenever it is shown again, at most once a minute. When a new worker takes over, the app reloads into the new build at once on This Week, Progress, a preview or a past session. Mid-workout it waits until it is back on This Week, so a set or a workout in progress is never cut off.

**Export and import** live in the ⋯ menu. Export downloads every stored session as JSON (`app: "bend"`, `schemaVersion: 1`). Import checks the whole file with the engine's rules and rejects it with the reason if anything is wrong. A valid file is merged: sessions you already have are skipped, and nothing stored is removed or replaced.

**Dev fixture.** The real A/B/C split in `src/plan/plan.ts` is still empty. In development, every day runs `src/app/dev-fixture.ts`: Smith squat + chest supported row, then bench press, with fixture cue texts, and the app shows a "dev fixture" chip. Production builds drop the fixture (`import.meta.env.DEV`); the root route is This Week, and Start workout stays hidden until the real split exists. `bun run size` fails if a production bundle still contains fixture copy.

## Server (not provisioned yet)

No database exists yet. Until the operator provisions one, every `/api` endpoint except `GET /api/health` returns 503 `{"error":"not provisioned"}`. `GET /api/health` always returns 200 with `db` set to `unprovisioned`, `ok` or `error`. It reports `ok` only when the connection is the `bend_app` role and that role cannot update, delete or truncate any table. Any other role, `bend_app` with more rights, or a database that has not answered within 3 seconds is `error`, and a wrong role is named in the function log. The app keeps working offline from IndexedDB either way, and the service worker never caches or intercepts `/api/*`.

`api/index.ts` is the Vercel function. It hands every `/api/*` request to `server/app.ts`, which talks to Neon Postgres over HTTP.

**Endpoints.** `POST /api/auth/register/options` and `/verify` add the one passkey. They need the `x-bend-setup-token` header and work only while no active passkey exists. `POST /api/auth/login/options` and `/verify` sign in. `POST /api/auth/logout` signs out. `GET /api/auth/status` says whether an active passkey exists, so the app can offer sign-in or setup; it needs no sign-in and writes nothing. `GET /api/me` says who is signed in. `POST /api/sessions` takes a backup file (`app: "bend"`, `schemaVersion: 1`), checks it with the same rules as import, and stores the sessions it does not have yet. `GET /api/sessions?after=<seq>&limit=<n>` returns `{ sessions, next }`: up to `limit` (default and most 200) rows stored after seq `after` (default 0), in the order they were stored, each `{ seq, source, key }`, and `next`, the seq to ask after for the next page, or `null` on the last. `key` is the session's `client_key`, the `sessionKey()` the sync stored with it, which holds the whole session with every value exactly as sent. It is sent as JSON, not as a string, so nothing in it is escaped twice. It is about the size of the request that carried it, so every session `POST` took comes back whole. A spreadsheet row comes with `key: null`, and so does a key that is not JSON, which only a row written by hand can have. A page stops before the key that takes it past about 1 MB, but always holds one row. It reads in one read-only transaction and writes nothing. Any other parameter, or a value out of range, is a 400. bend has one lifter, so the signed-in passkey owns every session. Challenges and the login session are signed, short-lived `HttpOnly` cookies.

**Known limits of stateless cookies.** Logout clears the cookie only in that browser. A copied session cookie works for up to 12 hours unless its passkey is revoked, and every signed-in request checks for a revocation. Each login challenge signs in once: the server records it in `passkey_challenge_uses` when it is used. Two registrations at the same instant can both succeed. Both need the setup token, so both passkeys are the operator's, and the operator can revoke one. A registration the server refuses can still leave a passkey on the device. Each registration has its own user handle, so that passkey sits beside the stored one instead of replacing it. Sign-in offers only the stored one, and the extra one can be deleted on the device.

**Vercel environment.** Set these, and nothing else, in Vercel:

| Variable              | Value                                                                         |
| --------------------- | ----------------------------------------------------------------------------- |
| `DATABASE_URL`        | Connection string for the `bend_app` role                                     |
| `BEND_RP_ID`          | Passkey relying party id, the bare host: `bend.snirsh.codes`                  |
| `BEND_ORIGIN`         | `https://bend.snirsh.codes`                                                   |
| `BEND_SESSION_SECRET` | Random string of at least 32 characters. It signs the cookies.                |
| `BEND_SETUP_TOKEN`    | Random string of at least 16 characters, needed once to register the passkey. |

The trainer, backup and owner connection strings stay on the operator's machine. They never go into Vercel.

**Schema.** `db/migrations/0001_init.sql` creates the tables. Every table is append-only: triggers reject `UPDATE`, `DELETE` and `TRUNCATE` for every role, the owner included, and every insert writes a row to `audit_log`. The owner can still disable a trigger, so the grants are what limit the app and the trainer. A session's sets must be inserted in the same transaction as the session, with no savepoint between them, so a stored session never changes. An app session must have at least one set by the time that transaction commits, since its stored key would turn away every later sync of it. The database tells by the transaction that inserted the session row, not by `created_at`, which the writer sets. `db/grants.sql` gives `bend_app` and `bend_trainer` `SELECT` and `INSERT` only. Nothing in this repo runs either file against a real database. `bun test` runs both against an in-memory Postgres (PGlite).

**Two kinds of sessions.** App sessions (`source` is `app`, `sync` or `import`) have a `client_key` from `sessionKey()`. The database stores its SHA-256 in `client_key_sha256` and dedupes on that, because a key with long exercise ids is too big to index, so a repeated sync or import adds nothing. Every set has an exercise id, weight, reps and RIR. Spreadsheet history (`source` is `import_xlsx`, imported in slice 2) has no `client_key`. It dedupes on `source_ref`, the sheet's session id. Its `label` keeps the sheet's workout label, and `letter` is set only when the label is A, B or C. Its `recovery` and `note` keep the sheet's text exactly, spaces and line breaks included. A cell with nothing but spaces is stored as NULL. Its sets keep the exercise name as written, trimmed of outer spaces, may have no exercise id and no RIR, and a set that was not done may have no weight or reps. Spreadsheet history is stored only. It does not feed `nextSession`: `GET /api/sessions` returns it as stored, and the app reads past it (see History from the server). The engine's rules for sets logged in the app are unchanged.

**Provisioning (operator only).**

1. Create the Neon project in AWS eu-central-1 (Frankfurt). `vercel.json` runs the function in `fra1`, next to it. As the database owner, run `db/migrations/0001_init.sql`, then `db/migrations/0002_trainer_gate.sql`.
2. As the owner, create the two login roles with SQL: `create role bend_app login password '...'` and the same for `bend_trainer`. Do not create them in the Neon Console. Neon makes console roles members of `neon_superuser`, which can write every table, and `db/grants.sql` refuses to run for them.
3. As the owner, run `db/grants.sql`.
4. Set the Vercel variables above and redeploy.
5. Check that `GET /api/health` returns `{"db":"ok"}`. `error` with a role in the function log means `DATABASE_URL` is not the `bend_app` connection string, or `bend_app` has more rights than `db/grants.sql` gives.

**Backup.** `bun scripts/backup.ts --out <file>` writes every table to a JSON file in one read-only transaction. It reads `BEND_BACKUP_DATABASE_URL`, then `DATABASE_URL`. It refuses an existing file, a name ending in `.partial-` and 8 hex digits (the name of an unfinished backup), and a path inside the repo. The repo is always this checkout, plus every linked worktree that `git worktree list` names. Inherited `GIT_` variables are ignored. When git cannot list the worktrees, no path can be shown to be outside them, so the script refuses every path. It writes to `<file>.partial-<random hex>` beside it and gives the backup its name only once it is complete, so a file at `<file>` is always a whole backup. It reports success only after the file and its folder are synced to disk, so the backup and its name survive a crash. A run that is killed leaves the `.partial-` file, which is safe to delete. The file's `sessions` list is a normal backup, so the app's Import accepts it.

**Importing spreadsheet history.** `scripts/import-xlsx.ts` reads the gym-progress spreadsheet export and stores its `Sessions` and `Sets` sheets as spreadsheet history. It ignores `Progress` and never unpacks it, so a broken `Progress` sheet changes nothing. It finds each sheet's header row by its labels and each column by its label, so title rows and column order do not matter.

```sh
# Keep every file outside the repo, for example in ~/bend-private.
bun scripts/import-xlsx.ts ~/bend-private/history.xlsx --offline   # check the file only
bun scripts/import-xlsx.ts ~/bend-private/history.xlsx --map ~/bend-private/map.json --report ~/bend-private/report.json
bun scripts/import-xlsx.ts ~/bend-private/history.xlsx --map ~/bend-private/map.json --apply --backup ~/bend-private/backup.json
```

- A dry run is the default. It checks every row, looks up the sessions already stored in one read-only transaction, and prints counts only. No exercise name, weight, date, label, note, session id or file path reaches stdout or stderr. It exits 1 when a row has a validation error.
- Dates are read in UTC, so the same file gives the same dates on every machine. A date before 1990 is a validation error, since a cell holding only a time reads as 30 December 1899.
- `--offline` checks the file and never connects. Without it the script needs `BEND_IMPORT_DATABASE_URL`, and it reads no other variable.
- `--report <file>` writes the detail as JSON: each validation error and flag with its sheet and row, the exercise names with no catalog id, and each session's status. The file is new and readable by its owner only (0600). The script refuses a report path inside the repo, by the same rule as the backup, and an existing file.
- `--map <file>` maps each exercise name as written, trimmed, to a catalog id: `{"Bench press": "bench"}`, or `{"Curl": {"id": "curl", "dumbbell": true}}`. The script refuses any other shape, and a name or field given twice, before it reads the spreadsheet.
- `--apply --backup <file>` inserts the sessions that are not stored yet. It needs a backup from `bun scripts/backup.ts`. The backup file and its `exportedAt` must both be from the last 60 minutes, allowing up to 5 minutes ahead for clock skew, and it must not be, or link to, a `.partial-` file that the backup never finished, and it must have `app` `bend`, `schemaVersion` 1, a `sessions` list and every table. The 60 minutes are checked again before each session goes in, and the run stops once the backup is too old. The script does not check that the backup is of the database it imports into. It refuses a spreadsheet with any validation error. A session whose `Done sets` is more than its done rows in `Sets` is one, since a stored session is sealed and a missing set could never be added later. Fewer, and a `Total reps` that differs, are only flagged. A workbook that marks its 1904 date system as `date1904="true"` is refused, because the reader would read every date 1462 days early. So is one whose `Sessions` or `Sets` sheet has a cell typed as a date that is not a real day, such as 30 February, which the reader would roll over to March. So is one with a stray cell so far from the data that reading the grid would need more than 10 million cells. A cell holding a formula error such as `#N/A`, in a column the script reads, is a validation error, since the reader would give it as empty.
- It only inserts. Each session goes in with its sets in one statement, so it lands whole or not at all. A database error stops the run and names the sheet row and SQLSTATE, never the database's message. When the database gives no answer, the script says it cannot tell whether that session was stored. A rerun skips every stored session, so it picks up where the last run stopped.
- Weights are stored as written. An exercise is a dumbbell exercise when its name has the word `db`, `dumbbell` or `dumbbells`, unless the map's `dumbbell` says otherwise. A dumbbell set with a weight is stored as the combined weight (`weight_basis` is `combined`), unless the set looks logged per hand. Those sets keep a null `weight_basis` and are flagged in the report. A set with no weight has a null `weight_basis` and no flag. A set marked not done keeps any weight or reps it has, as written, and is flagged in the report and counted in the summary. A set's RIR is null.
- The spreadsheet holds personal data. The script refuses an input file inside the repo or any of its worktrees. Never commit a real export or report. The tests build a synthetic spreadsheet in a temp folder.

## Trainer

**Coach links.** Append one query to `https://bend.snirsh.codes/`.

| Query                             | Opens                                                                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `?tab=week` or `?tab=today`       | Today (This Week)                                                                                                                                                                                |
| `?tab=history` or `?tab=progress` | History (Progress)                                                                                                                                                                               |
| `?tab=next`                       | Up next preview. Start still requires a tap.                                                                                                                                                     |
| `?session=42`                     | Session with `sessions.seq` 42, including spreadsheet imports. Use `sessions[].seq` from `trainer.ts context`. Keep using the UUID for `note --session`. Local-only sessions need to sync first. |
| `?trainer=1`                      | Trainer notes on This Week                                                                                                                                                                       |
| `?proposal=<uuid>`                | Pending plan revision by `pendingProposals[].id`                                                                                                                                                 |
| `?question=<uuid>`                | Open question by `openQuestions[].id`                                                                                                                                                            |

Plan approvals focus the existing decision card. Other questions and proposals show read-only text. A resumed workout takes priority. Missing targets return to This Week after the relevant reads settle. Offline links can use cached sessions, but trainer items require sign-in and a fresh feed.

The trainer is a separate bot. It connects to the database as `bend_trainer` and writes only through `scripts/trainer.ts`. Snir reads what it writes, and answers its questions, through three app endpoints.

**The CLI.** `bun scripts/trainer.ts <command> [flags]` connects with `BEND_TRAINER_DATABASE_URL`. It refuses a connection string for any other role unless you pass `--allow-role-mismatch`. Commands that take JSON read it from `--file <path>` or from stdin. Every command prints JSON. Exit code 2 means bad usage or input, and 1 means the database refused or failed. Every write is one `INSERT`. With `--dry-run`, a write command checks its input and prints what it would write, without connecting. The CLI refuses input the database cannot store: text with U+0000 or a lone surrogate, and a number too large to be finite, such as `1e400`.

The CLI never prints the connection string, or any part of it but the role name. Before it prints anything, it replaces the connection string and its password, raw and decoded, with `<redacted>` in every string and key, so the output stays valid JSON. It refuses to connect when `BUN_CONFIG_VERBOSE_FETCH` is set: Bun then prints every request with its headers, and the Neon driver sends the connection string in a header.

```sh
bun scripts/trainer.ts context --weeks 2
bun scripts/trainer.ts propose-plan --file proposal.json
bun scripts/trainer.ts activate-plan --proposal <proposal id>
echo '{"body":"Depth held on the last set."}' | bun scripts/trainer.ts note --session <session id>
echo '{"body":"Warm up longer before squats."}' | bun scripts/trainer.ts note --letter A
echo '{"body":"Deload week: stop two reps short."}' | bun scripts/trainer.ts note --week 2026-12-06
echo '{"body":"How did you sleep?","options":["well","badly"]}' | bun scripts/trainer.ts ask
echo '{"kind":"plan-approval","proposal":"<proposal id>","body":"Switch to three days a week?"}' | bun scripts/trainer.ts ask
echo '{"key":"sleep_hours","value":6,"status":"inferred","source":"session notes"}' | bun scripts/trainer.ts fact
```

- `context` writes nothing. It prints the active plan, the pending proposals, the sessions and notes of the last `--weeks` weeks (1 to 52, default 4), every open question and those asked or answered in that time, the latest row of each fact, and the latest 30 check-ins with their date, sleep hours and bodyweight. A plan-approval question carries its `proposal`, as in the feed.
- `propose-plan` stores a `proposed` plan revision. Its JSON has `rationale`, `plan`, `trainingDays`, `slotsPerWeek` and an optional `effectiveWeek`, which must be a Sunday. `trainingDays` lists weekdays from 0 (Sunday) to 4 (Thursday), and `slotsPerWeek` is 1 to 5. Both are required, so a proposal never falls back to the defaults and resets Snir's days. `parsePlan` in `src/engine/validate.ts` checks `plan`, which may also hold `minSessionsPerWeek` (1 to 5). Each exercise has 1 to 20 sets and a rep range within 1 to 100. Days A, B and C each need at least one block, and an exercise appears at most once in a day, as the app logs sets by exercise. The same holds for a day's bridge workout: two bridge swaps may not lead to one exercise, and a proposal's bridge workout may not drop every exercise of a day.
- `activate-plan` stores an `active` copy of a proposal, when the database allows it. On a database without migration 0002, or where its gate trigger would not fire (disabled, or set to fire only on replicas), it stores nothing and says so, as the gate would not run there.
- `note` stores a note, addressed with at least one of `--session <id>`, `--letter A|B|C` and `--week <a Sunday, YYYY-MM-DD>`. With `--session` it is a `review` of that session, and it takes the session's letter unless `--letter` names another. A history session with no rotation letter gives none. Without a session, `--week` makes a `week` note for that week, and `--letter` makes a `pre` note for workouts of that letter. The two do not go together without a session. The app shows a note before a workout when its letter is that workout's, or when it is a `week` note for the current week, newest first, until newer notes replace it. The feed gives a note stored with no letter its session's letter, so notes written before the CLI copied it still show.
- `ask` stores a question, with optional `options` and `context`. Snir answers an ordinary question in free text, so its options are suggestions. With `"kind": "plan-approval"` and a `proposal`, it asks Snir to accept or reject that proposal, and the options are always `accept` and `reject`.
- `fact` stores a profile fact. Its `status` is `confirmed` when Snir said it, `inferred` when the trainer deduced it, and `retracted` when it no longer holds. `asOf` is an optional date.

**The routine.** [docs/trainer-routine.md](docs/trainer-routine.md) explains how the coach runs `bun scripts/routine.ts`, which writes only through this CLI and never activates a plan.

**Propose-only for the first 14 days.** For 14 days after its first write, the trainer may only propose plans. The database enforces this, not the CLI. Migration 0002 adds a trigger on `plan_revisions` that refuses an `active` row from `bend_trainer` unless both of these hold:

1. Its `based_on` is a `proposed` revision, and it copies that proposal's plan, training days, slots per week, week start and effective week. So activating cannot change the plan Snir saw.
2. Snir accepted that proposal, or 336 hours have passed since the trainer's first write and Snir has not rejected it.

The first write is the earliest `audit_log` row with actor `bend_trainer` in `plan_revisions`, `session_notes`, `trainer_questions` or `profile_facts`. `audit_log` is the only record of who wrote a row: questions and facts have no author. Only the audit trigger writes `audit_log`, and the trainer cannot insert into it. The window is 336 hours rather than 14 calendar days, because a day across a change of clocks is 23 or 25 hours long.

Only a pending proposal activates: one that no active row is based on, and that is newer than the current plan. Otherwise the error starts with `superseded:`, so a retried activation cannot add a second row or bring back an older plan. Trainer activations take a lock that lasts until their transaction ends, so two at once run one after the other and the second sees the first. A proposal counts as accepted when the latest answer to its plan-approval question is `accept`, so a later `reject` withdraws an earlier `accept`. A proposal whose latest answer is `reject` stays blocked after the 14 days too, and its error message starts with `rejected:`. When the window is still open and the proposal is not accepted, the error message starts with `propose-only:`. Other triggers make the trainer write plan revisions and session notes as author `trainer`, and refuse any answer but `accept` or `reject` to a plan-approval question. The owner's own inserts are not gated.

The `plan_revisions` trigger also refuses an activation that runs at any isolation level but READ COMMITTED. Under REPEATABLE READ, the trigger would read an older snapshot and could miss a `reject` that Snir gave since. `activate-plan` runs one statement at the default level, READ COMMITTED.

The database dates every row the trainer inserts. A trigger on `plan_revisions`, `session_notes`, `trainer_questions`, `profile_facts` and `exercises` sets `created_at` to the time of the insert (`clock_timestamp()`, not the transaction's start), whatever value the trainer gave. An activation is dated again once it holds the activation lock, so active rows sort in the order they went in. The current plan is the latest active row by `created_at`, so a future date would keep a trainer plan current over every later one. The owner's inserts keep the `created_at` they give.

**Approving early.** Snir answers the plan-approval question with `accept` through `POST /api/trainer/answers`. Then the trainer runs `activate-plan`. The answer alone activates nothing, because `bend_app` cannot write `plan_revisions`.

**Endpoints.** All three need a signed-in session, and all three answer 503 until the server is provisioned. `GET /api/trainer/feed` returns the active plan, the pending proposals, the latest 20 session notes (newest first) and the open questions. A proposal is pending when it is newer than the active plan, no active row is based on it, and its approval question was not last answered `reject`. Each pending proposal has `questionId`, its latest plan-approval question or `null`, and `verdict`, `accept` once Snir accepted it or `null`. An answered question leaves the open questions, so this is where Snir finds the id to withdraw an acceptance by answering `reject`. Each question has a `proposal` field. A plan-approval question holds its full proposal there, so Snir sees the plan he is asked about even after it stops being pending. An ordinary question has `null`. `POST /api/trainer/answers` takes `{"questionId": "<id>", "body": "..."}` and stores one answer. The body is trimmed and may hold at most 2000 characters. An unknown question is a 404. A plan-approval question takes only `accept` or `reject`. Any other question takes free text, whatever its options say. `GET /api/progress` returns the latest 30 plan revisions without their plans, plus the current plan when older, the latest 30 week notes, and the latest 90 check-ins that have sleep hours or bodyweight, each list newest first. Each revision has `current`, true only for the plan the trainer feed returns as active. A revision's reason and a note's body are cut at 2000 characters. Sleep hours are rounded to hundredths, and a bodyweight outside 1 to 1000 kg is `null`, so a value too large or too small for a float cannot fail the reply. It writes nothing.

**Provisioning.** As the owner, run `db/migrations/0002_trainer_gate.sql` after `0001_init.sql`. It works before or after `db/grants.sql`. The table grants cover the columns it adds, and a trigger needs no `EXECUTE` grant to fire. It adds `trainer_questions.proposal_id` and `profile_facts.status`, which is `confirmed` unless the insert says otherwise. Keep `BEND_TRAINER_DATABASE_URL` on the operator's machine, like the backup and owner connection strings.

## License

This project is licensed under the [MIT License](LICENSE).

Made by [Snir Sharristh](https://snirsh.codes).
