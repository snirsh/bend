# Design system

The app's look lives in one stylesheet, `src/app/styles.css`. Dark is the primary scheme. Light follows `prefers-color-scheme: light` and maps the same token names to its own values, so a rule never names a scheme.

## Tokens

Contrast is the WCAG ratio against `--bg`, then `--surface`, measured for these exact values.

| Token          | Dark      | Light     | Use                                                                                                                                                                                                                           |
| -------------- | --------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--bg`         | `#0b0b0b` | `#f5f5f2` | Page background, and the fill of a tile with no card.                                                                                                                                                                         |
| `--surface`    | `#151515` | `#ffffff` | Card fill.                                                                                                                                                                                                                    |
| `--line`       | `#2a2a28` | `#e2e2de` | Card borders and dividers.                                                                                                                                                                                                    |
| `--chip`       | `#1f1f1e` | `#ebebe7` | Pressed and hovered fills, disabled buttons.                                                                                                                                                                                  |
| `--fg`         | `#f5f5f2` | `#111111` | Text. 18.0 and 16.7 dark, 17.3 and 18.9 light.                                                                                                                                                                                |
| `--muted`      | `#9b9b96` | `#5c5c58` | Secondary text. 7.1 and 6.5 dark, 6.1 and 6.7 light.                                                                                                                                                                          |
| `--dim`        | `#7c7c78` | `#6b6b67` | Dimmed text, such as a missed tile, the weight placeholder and a disabled stepper. 4.7 dark and 4.9 light on `--bg`. Dark gives 4.4 on `--surface`, so use it for text on `--bg` only. The setup field's border also uses it. |
| `--accent`     | `#22e33a` | `#166534` | The next session and the current set, the primary button fill, a checked choice, a running or finished timer, the current tab, the latest point of a line and this week's bar. 11.4 and 10.5 dark, 6.5 and 7.1 light.         |
| `--accent-ink` | `#0b0b0b` | `#ffffff` | Text on `--accent`. 11.4 dark, 7.1 light.                                                                                                                                                                                     |
| `--lime`       | `#c8f031` | `#3f6212` | The `bend` wordmark, the trainer-note and trainer-review headings, and the workout's mode badge. 15.0 and 13.9 dark, 6.5 and 7.1 light.                                                                                       |
| `--rest`       | `#ff7a45` | `#c2410c` | Errors and destructive actions.                                                                                                                                                                                               |
| `--ring`       | `#f5f5f2` | `#111111` | Focus ring, 2 px solid.                                                                                                                                                                                                       |

Scheme-free tokens:

| Token                                                           | Value                    | Use                                                                      |
| --------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------ |
| `--text-xs`, `--text-sm`, `--text-md`, `--text-lg`, `--text-xl` | 11, 13, 15, 28 and 34 px | Kickers, meta lines, rows and buttons, big letters, the screen title.    |
| `--radius-card`                                                 | 16 px                    | Cards, tiles, fields, dialogs, and notices under a title or in the menu. |
| `--radius-pill`                                                 | 999 px                   | Pill buttons and chips.                                                  |
| `--border`                                                      | 1 px                     | Card, tile, button and divider borders.                                  |
| `--touch`                                                       | 44 px                    | The smallest target for any control.                                     |
| `--column`                                                      | 430 px                   | Width of the app column, which the tab bar lines up with.                |
| `--tabbar`                                                      | 57 px                    | Height of the tab bar, kept free at the foot of the app column.          |

Geist is subset to weights 400 to 700, so a light title is weight 400 at a large size. Dimmed text uses `--dim`, never opacity, so it keeps its contrast.

The move posters in `public/moves` are drawn with `--fg`, `--muted`, `--line` and `--surface`. After a change to any of them, run `bun run posters`, or the loop's first frame stops matching its poster.

## Patterns

Every screen is built on these patterns.

**Title bar.** `AppBar` with a `title` puts the screen's h1 at `--text-xl`, weight 400, with the week range under it. The `bend` wordmark, the dev fixture chip and the menu sit at the end. Without a `title`, the wordmark sits above the meta line.

**Card.** `.card`: `--surface` fill, a `--border` of `--line`, `--radius-card` corners and 16 px padding. A card is a `<section>` named by its first heading. Its heading, `.card-head`, is 11 px uppercase with wide tracking. The heading is the label: nothing sits above it. A card with no heading of its own, such as a past session's or the preview's, is a plain `<div>`. Muted text in a card, such as an empty state or a hint, is `.card-empty`.

**Tile.** One `<li class="slot" data-state>` per slot of the week, three to a row, each a `<button>` that opens the slot's preview. The letter sits top left, the mark top right, and the status with a chevron along the bottom. The button's name is `Session A, <status>, preview`.

| `data-state` | Mark  | Look                                          |
| ------------ | ----- | --------------------------------------------- |
| `done`       | Check | Card fill.                                    |
| `next`       | Dot   | Card fill, `--accent` border and status text. |
| `open`       | None  | Dashed border, no fill: still to come.        |
| `optional`   | None  | Dashed border, no fill: still to come.        |
| `missed`     | Dash  | No fill, text and marks in `--dim`.           |

**Today card.** The card under the tiles. Its heading is the day: Training day with an `--accent` dot, Rest day, or Done for today. The next session's letter sits large on the right, then `Session B`, then its moves with `<Dose>` (`src/app/ui/Dose.tsx`), the same sets × reps the preview shows, from the same `previewDay`. Start follows `todaysStart`: the primary button on a training day with nothing logged, the secondary button on any other day, and no button when the plan day has no moves. When the engine refuses the history, its message replaces the card.

**Note card.** `TrainerNotes`, on This Week, the preview and the workout. The heading, Trainer notes, is in `--lime`. Each note keeps its line breaks and shows the day it was written.

**Tab bar.** `TabBar` (`src/app/ui/TabBar.tsx`) is a `<nav>` of three buttons, Today, Up next and History, fixed to the bottom of the 430 px app column above the safe area. The current tab is `--fg` with a short `--accent` underline and carries `aria-current="page"`. The others are `--muted`, and a disabled Up next is `--dim`. The app column keeps the bar's height free at its foot, so the bar covers nothing. The bar comes after the footer in the page, so focus reaches it last, where it shows. It shows on This Week, the preview, Progress and a past session, and nowhere else: not on Add a past session, a sub-flow of Progress whose form a stray tap would drop, not in a workout, on the finished screen, on sign-in or setup, or when storage failed.

| Tab     | Opens                                                                      | Current on                                                       |
| ------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Today   | This Week.                                                                 | This Week.                                                       |
| Up next | The next session's preview, as a tap on its tile opens it (`nextPreview`). | That preview. A preview of any other session has no current tab. |
| History | Progress.                                                                  | Progress and a past session.                                     |

Up next is the session Start opens. When the engine refuses the history, it is the week's first tile still to do. With nothing to open, Up next is off. When the week has no tile for the session, Back from its preview returns to This Week without focusing a tile. A preview of another session has no current tab because none of the three screens is on view: Up next names one session, and Today names This Week. The current tab does nothing when pressed. Any other tab moves focus to the new screen's heading, as every screen change does.

**Buttons.** `.btn` is a full-width pill, 52 px tall. `.btn-primary` fills with `--accent` and writes in `--accent-ink`. Disabled, it fills with `--chip` and writes in `--muted`. `.btn-secondary` is outlined in `--line`. `.btn-danger` is outlined in `--rest`, and disabled it turns `--line` with `--muted` text. A button right after another sits 8 px below it. A screen shows at most one primary button.

**Focus and targets.** Every control is at least 44 × 44 px (`--touch`). Focus shows a 2 px `--ring` outline. A control flush with its container's edge insets the outline (`outline-offset: -2px`). A heading that takes focus after a screen change shows no outline: it is a landing point, not a control. Hover styles sit under `@media (hover: hover)`, and reduced motion turns off every transition. In forced colors the dots, the current tab's underline, the switch thumb and the week bars draw in `CanvasText`, a checked RIR, the checked switch and a checked lift fill with `Highlight`, and the primary pill keeps a border.

**Workout.** `Active` in `src/app/ui/App.tsx`, top to bottom: the title, the loop and cue, the set card, the day list, Rough night, the timer cards, then the note card. The title, `.title`, is an h1 at `--text-lg`, or 24 px below 360 px so a two-line title leaves Log set on screen, weight 400, with `--muted` lines under it at `--text-sm`. The loop and the cue are two cards side by side. The cue's heading is a `.card-head` in `--muted`.

**Set card.** `SetStage` (`src/app/ui/SetStage.tsx`) is a `.card.set-card`. Its head is Up next with an `--accent` dot, and, outside normal mode, the mode badge: a mono pill in `--lime`. The exercise is an h2 at 24 px, weight 500. Weight and reps are `--bg` wells with `--radius-card` corners, a centered Geist Mono number and round 44 px steppers in `--fg`. The field to fill first, and a focused field, take an `--accent` border. RIR is six 44 px pills, and the checked one fills with `--accent`. Log set is the primary button. Its labels and numbers sit in fixed line boxes, so the swap to Geist does not resize its rows. At 320 × 640 Log set stays on screen with the longest catalog name, and below 360 px the card's sides and the RIR gaps narrow so every pill keeps 44 px.

**Day list and Rough night.** The day list is a card, This session, with one row per move of the day in workout order: its name, its target from the engine as `<Target>` (`src/app/ui/Dose.tsx`, "26 kg × 8 × 2", or "8 × 2 · pick a weight" before a weight exists), then one pill per set. Every pill is there from the start at a fixed 40 px height, so logging a set moves nothing. A done set has a `--bg` fill, its weight × reps, and under it `hit` in `--accent` or `miss` in `--rest`: the word carries the result, the colour only repeats it. A set hits when it reaches the target reps at the target weight or heavier, and at the top of the range with RIR 2 or less (`hitsTarget` in `src/engine/progression.ts`). The current set has an `--accent` border, reads "now" and carries `aria-current="step"`; a set still to come has a dashed border and reads "set 3". A finished move's name is `--muted`. Rough night is a switch: a `--chip` track with a `--muted` thumb, and when on, an `--accent` track with an `--accent-ink` thumb.

**All sets logged.** A card with the session as its `.card-head`, the screen's h1 at the Today card's title size, a `--muted` line, and Finish session as the primary button.

**Timer card.** Rest and Cooldown are two cards side by side, each a `.card` named by its h2, a `.card-head`. The status sits at the end of the heading row in mono `--muted`. The time is Geist Mono at `--text-xl` on a 40 px line. The buttons are outlined 44 px pills, two to a row. Below 360 px the cards take 12 px padding, so two buttons still fit in each card at 320 px.

| `data-state` | Status        | Look                                                       | Buttons      |
| ------------ | ------------- | ---------------------------------------------------------- | ------------ |
| `idle`       | ready         | Card.                                                      | Start        |
| `run`        | Its full time | `--accent` border, and an `--accent` dot before the label. | Pause, Skip  |
| `paused`     | paused        | Card.                                                      | Resume, Skip |
| `done`       | done          | `--accent` border, and the time in `--accent`.             | Again, Clear |

**Finished.** `Finished` in `src/app/ui/App.tsx`: the title, with the set count and whether the session synced under it, then a Logged card, then the timer cards with the cooldown running. The Logged list uses the Today card's rows. A move's sets take at most 60 percent of the row and wrap beyond it, and its name wraps in the rest. Under them, Next time gives the move's next target in `--fg`: the engine's prescription for the same day from history that holds the session just saved (`nextTargets` in `src/app/preview.ts`). Start next session is the primary button and Back to this week the secondary.

**Notice.** `.notice` is a `--surface` box with a `--line` border and 12 px corners. An error takes a `--rest` border, and a success, such as Session added, an `--accent` one. Under a screen title and in the menu it takes card corners, and under a title it keeps to the column's gap, as a card does. This Week and the workout keep the 12 px notice.

**Progress.** `Progress` in `src/app/ui/Progress.tsx`. The `.title` block holds the h1 and the number of sessions on this device. Six cards follow, each named by its `.card-head` h2. In order they are Lifts, Sessions per week, Sessions, Trainer review, Bodyweight and Sleep. Bodyweight and Sleep show only when a check-in carries them. The Trainer review heading is in `--lime`, as on the note card. A section with nothing to show says so in `.card-empty` text.

**Lifts.** A row per lift in the Today card's language, the name on the left and the latest top set in mono on the right. Each row is a native radio stretched over the row and 8 px past each end, so the row is the 44 px target and the inset focus ring clears the text. The checked dot fills with `--accent`. The picked lift opens under its row with its latest set in 32 px mono, a `--muted` line through its last 12 top sets with the latest point in `--accent`, and its best set. A check-in card shows its latest value and line the same way.

**Sessions per week.** A column per week for the last 8 weeks, Sunday to Saturday. Past weeks are `--fg` bars and this week is a dashed `--accent` outline. A dashed `--muted` line marks a full week, and each count sits on the card fill, so the line breaks where they cross. With no history the chart keeps its height and says so.

**Sessions list.** The Sessions card lists the newest 10 sessions, a row each with the date, the letter, the set count in mono and a chevron. A row reaches 8 px past the dividers, so its `--chip` hover fill and inset focus ring clear the text. Below 360 px its text drops to 14 px, so a year-old date beside 18 sets keeps every part on one line. Show all is the secondary button.

**Session detail.** `SessionDetail` in `src/app/ui/SessionDetail.tsx`. The `.title` block holds the session's letter, then its date, sets and moves. One card holds the exercises, ruled apart. Each name is an h2 at `--text-md`, weight 500, and these are the only h2s on the screen. Its sets are a table with an uppercase `--text-xs` `--muted` header, mono numbers set right and a `--line` rule above each set. A session not on this device says so under its title, with Back to Progress as the secondary button.

**Add a past session.** `PastSession` in `src/app/ui/PastSession.tsx`, opened by the Sessions card's Add a past session text button, with no tab bar. The form is the set card's language in three cards: Date (a `.field` well, no date after today), Session (the RIR pills' style, A, B and C) and Rough night; the sets entered so far as Session detail's tables, each set with a 44 px remove button; and Add a set, the move picker (this session's moves first, then the rest of the catalog) over `SetFields`, with Add set as the secondary button and the last set added said under it. Review and save is the primary button. A field in error takes `aria-invalid` and its `--rest` message at `--text-sm` under it, and Review and save focuses the first one. The confirm step is Session detail's summary with its h1 focused, then what saving changes, only where it applies (today done, the next letter, next targets from the engine), the notice that a saved session cannot be edited or deleted, and Save session. A session already stored shows an error notice in place of all three.

**Preview.** `Preview` in `src/app/ui/Preview.tsx`. The `.title` block holds the session, then its sets and moves. One card lists the planned moves as rows ruled apart. Each name is an h2 at `--text-md`, weight 500, with its dose and target in mono and its Cues disclosure. Start follows the Today card's rule inside the same card, the primary button for the next session and the secondary one when it starts anyway. A session that cannot start shows the hint in `.card-empty` text instead. When the engine refuses the history, an error notice replaces the card.

**Sign-in and setup.** `SignIn` in `src/app/ui/SignIn.tsx` keeps its own header with the wordmark and the meta line, then the `.title` block. Sign in with passkey and Set up passkey are primary buttons, disabled and reading Waiting for passkey… while a passkey is pending. The setup form is a card. Its Setup token label takes the `.card-head` style, and the field is a `--bg` well with card corners, mono text, a `--dim` border that keeps 3:1 against both fills, and an `--accent` border on focus. Continue on this device is the secondary button.

**Menu.** `Menu` in `src/app/ui/Menu.tsx` is a modal dialog with card corners, the card fill and a `--line` border. Its title is an h2 at `--text-lg`, weight 400. Export backup, Import backup, Notify me when rest ends, Sign in and Sign out are rows 45 px tall with `--line` rules and a `--chip` hover fill. They stay inside the dialog's padding, where a tap closes the menu. Close is the secondary button. During a workout Finish early follows it as `.btn-danger`, 16 px below so the destructive action stands apart. A backup or sign-out notice sits under the buttons. The cue detail sheet is a dialog with the same corners, fill and border.
