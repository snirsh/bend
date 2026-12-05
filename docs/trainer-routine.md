# Run the trainer routine

The coach is the agent that writes the trainer's words. `scripts/routine.ts` supplies everything else: what is due, the checks on each text, and the writes. Every write goes through `scripts/trainer.ts` in the same process, as `bend_trainer`, so the routine has the same rules as the CLI. It connects with `BEND_TRAINER_DATABASE_URL`, refuses any other role, refuses to run while `BUN_CONFIG_VERBOSE_FETCH` is set, and prints `<redacted>` in place of the connection string.

## Plans stay proposals

The routine proposes plans and never activates one. It has no command that activates a plan, and its single call into `scripts/trainer.ts` accepts only `context`, `note`, `ask`, `fact` and `propose-plan`. Each weekly proposal comes with a plan-approval question, and Snir accepts or rejects it in the app. The 14-day propose-only gate of `db/migrations/0002_trainer_gate.sql` still applies to anything else that writes as `bend_trainer`. Activating a plan without Snir needs a separate, explicit yes, and is not part of this routine.

## Run it

1. Run `bun scripts/routine.ts due`. It prints JSON with `today` and a list of `orders`, and writes nothing. Run it as often as you like.
2. For each order, write the words the order asks for in a JSON file. Each order names its `command` and the `input` it takes, with the length limits.
3. Run the order's command with `--dry-run` first. It checks the input and prints what it would write, without writing.
4. Run the command without `--dry-run`. It checks again that the duty is still due, then writes.

```sh
bun scripts/routine.ts due
bun scripts/routine.ts session --session <session id> --file review.json --dry-run
bun scripts/routine.ts session --session <session id> --file review.json
bun scripts/routine.ts weekly --file week.json
bun scripts/routine.ts nudge
bun scripts/routine.ts gaps
bun scripts/routine.ts fact --file fact.json
```

Each command exits 0 when it wrote, 2 when the duty is not due or the input is wrong, and 1 when the database refused or failed. A command that writes more than one row checks every row with a dry run first. If a write still fails partway, run the same command again while its duty is still due: each duty works out what is missing from the rows that exist, and writes only that. After the weekly window closes, `weekly` does not finish a week whose approval question is missing. Ask it with `scripts/trainer.ts ask` instead. Run one command at a time: two `weekly` runs at once can both store a proposal.

## The duties

**Review a session.** A session is due when it was logged in the app within the last 7 days and has no review by the trainer, or has one but no note for the next workout written after it. The order holds the session, the last 6 sessions up to it, and the check-ins of the 14 days up to it. Write `{"review": "...", "next": "..."}`. `session` stores `review` as a review note on that session and `next` as a note for the next workout's letter. A session has one review. Once both notes exist, a second `session` for it exits 2. If only the review exists, `session` writes only the note for the next workout. When two reviews both lack that note, the later one gets it first, and the earlier one waits. Write notes for the next workout only through `session`: a note written with `scripts/trainer.ts note --letter` while a review waits counts as that review's note.

**Plan the week.** The weekly duty is due from 18:00 on the evening before the first training day of the week until that day ends. With the default training days, that is from Saturday 18:00 until Sunday ends. The order holds the week that is ending: its sessions, its check-ins, and the count of sessions against the week's slots. Write `{"note": "...", "proposal": {...}}`. `note` is the summary and the focus of the new week. `proposal` is the input of `scripts/trainer.ts propose-plan`, with a plain-language `rationale`. `weekly` stores the note as a week note, the proposal for the new week, and a plan-approval question for it. The duty is done for the week once the week note and the approval question exist, so a second run exits 2 and writes nothing. A proposal that Snir rejects is not proposed again that week. A proposal for the week that was stored without its question gets one only when its reason, its exercise names and its sets pass the checks below. Otherwise the order asks for a new proposal.

**Offer a shorter session.** When a training day passed with no session, the next training day may get one nudge. The routine writes it from a fixed text: a shorter version of the next workout. It stores the nudge as a note for that workout's letter, so the app shows it before that workout. When no session of the last 6 weeks shows the letter, it stores a week note that names no letter. A note for the next workout written after the quiet day counts as its nudge. There is no nudge on a rest day, on a day that already has a session, or once the week's slots are full. A training day of an earlier week never gets a nudge. Each training day with no session gets one nudge at most, and none while a nudge is already the newest note the app shows before that workout.

**Ask for missing data.** The routine first looks in the stored facts, the latest 30 check-ins and the session history. It asks only for what none of them holds. `gaps` asks one question with 2 to 4 quick answers, and only while no other question is open.

**Store what you learn.** When Snir answers a question from `gaps`, the next `due` lists a `fact` order with his answer. Store it with `fact`, which takes the input of `scripts/trainer.ts fact`. Take the answer from a `due` run just before you store it, because an answer Snir changes before the fact is stored is not seen afterwards. While that order is open, the routine does not ask the question again. The routine reads 6 weeks back, so store the fact within 6 weeks of the answer. After that, the routine no longer sees the answer and asks again. Store anything else you learn the same way, with the status `inferred` when you deduced it.

## Tone

Every note, question and proposal rationale the routine writes is gentle. It offers, and it never penalizes. A text that holds "make up", "catch up", "behind", "missed", "extra sets", "extra volume", "double up" or "penalty" is refused with exit 2, also with another dash for the hyphen, an invisible character inside, or a form such as "catching up". Facts are not checked, as they may quote Snir. A proposal never adds volume to make up for a session that did not happen. After a week with fewer sessions than the plan's minimum, `weekly` refuses a proposal that asks for more sets a week than the active plan. The check catches honest wording. It does not stop a writer who hides a phrase on purpose. The list lives in `scripts/routine-core.ts`.

## Settings

- **Training days.** The routine reads the training days and the slots per week from the active plan revision, columns `training_days` and `slots_per_week`. Without an active plan it uses `DEFAULT_WEEK` in `src/plan/week.ts`: Sunday to Thursday, 3 slots. To change the days, propose a plan with other `trainingDays`. Snir's accept only records his answer. The routine keeps the current active revision's days until the proposal is activated, which is a separate step outside the routine. The weekly evening then moves to the evening before the new first training day.
- **Time zone.** Every date and the 18:00 evening are local times in `Asia/Jerusalem`, the `TIME_ZONE` constant in `scripts/routine-core.ts`. Pass `--tz <IANA zone>` to use another zone. The routine never uses the zone of the machine it runs on.

## Scheduling

The routine schedules nothing. Whoever runs the coach decides when to call `due`. Once every few hours, plus once after 18:00 on the evening before the first training day, covers every duty.
