# Design system

The app's look lives in one stylesheet, `src/app/styles.css`. Dark is the primary scheme. Light follows `prefers-color-scheme: light` and maps the same token names to its own values, so a rule never names a scheme.

## Tokens

Contrast is the WCAG ratio against `--bg`, then `--surface`, measured for these exact values.

| Token          | Dark      | Light     | Use                                                                                                                            |
| -------------- | --------- | --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `--bg`         | `#0b0b0b` | `#f5f5f2` | Page background, and the fill of a tile with no card.                                                                          |
| `--surface`    | `#151515` | `#ffffff` | Card fill.                                                                                                                     |
| `--line`       | `#2a2a28` | `#e2e2de` | Card borders and dividers.                                                                                                     |
| `--chip`       | `#1f1f1e` | `#ebebe7` | Pressed and hovered fills, disabled buttons.                                                                                   |
| `--fg`         | `#f5f5f2` | `#111111` | Text. 18.0 and 16.7 dark, 17.3 and 18.9 light.                                                                                 |
| `--muted`      | `#9b9b96` | `#5c5c58` | Secondary text. 7.1 and 6.5 dark, 6.1 and 6.7 light.                                                                           |
| `--dim`        | `#7c7c78` | `#6b6b67` | Dimmed text, such as a missed tile. 4.7 dark and 4.9 light on `--bg`. Dark gives 4.4 on `--surface`, so use it on `--bg` only. |
| `--accent`     | `#22e33a` | `#166534` | The next session, the primary button fill, the current tab. 11.4 and 10.5 dark, 6.5 and 7.1 light.                             |
| `--accent-ink` | `#0b0b0b` | `#ffffff` | Text on `--accent`. 11.4 dark, 7.1 light.                                                                                      |
| `--lime`       | `#c8f031` | `#3f6212` | The `bend` wordmark and the trainer-note heading. 15.0 and 13.9 dark, 6.5 and 7.1 light.                                       |
| `--rest`       | `#ff7a45` | `#c2410c` | Workout timers, errors and destructive actions.                                                                                |
| `--rest-bg`    | `#1a100c` | `#fceee6` | Fill behind a running timer.                                                                                                   |
| `--ring`       | `#f5f5f2` | `#111111` | Focus ring, 2 px solid.                                                                                                        |

Scheme-free tokens:

| Token                                                           | Value                    | Use                                                                   |
| --------------------------------------------------------------- | ------------------------ | --------------------------------------------------------------------- |
| `--text-xs`, `--text-sm`, `--text-md`, `--text-lg`, `--text-xl` | 11, 13, 15, 28 and 34 px | Kickers, meta lines, rows and buttons, big letters, the screen title. |
| `--radius-card`                                                 | 16 px                    | Cards and tiles.                                                      |
| `--radius-pill`                                                 | 999 px                   | Pill buttons and chips.                                               |
| `--radius`                                                      | 14 px                    | Cards on screens not yet restyled.                                    |
| `--border`                                                      | 1 px                     | Card, tile, button and divider borders.                               |
| `--touch`                                                       | 44 px                    | The smallest target for any control.                                  |
| `--column`                                                      | 430 px                   | Width of the app column, which the tab bar lines up with.             |
| `--tabbar`                                                      | 57 px                    | Height of the tab bar, kept free at the foot of the app column.       |

Geist is subset to weights 400 to 700, so a light title is weight 400 at a large size. Dimmed text on This Week uses `--dim`, never opacity, so it keeps its contrast. The workout screen still dims its placeholder and disabled controls with opacity, which its restyle will replace.

The move posters in `public/moves` are drawn with `--fg`, `--muted`, `--line` and `--surface`. After a change to any of them, run `bun run posters`, or the loop's first frame stops matching its poster.

## Patterns

This Week is the first screen built on these patterns. The other screens keep their own layouts and take only the tokens.

**Title bar.** `AppBar` with a `title` puts the screen's h1 at `--text-xl`, weight 400, with the week range under it. The `bend` wordmark, the dev fixture chip and the menu sit at the end. Without a `title`, the wordmark sits above the meta line.

**Card.** `.card`: `--surface` fill, a `--border` of `--line`, `--radius-card` corners and 16 px padding. A card is a `<section>` named by its first heading. Its heading, `.card-head`, is 11 px uppercase with wide tracking. The heading is the label: nothing sits above it.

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

**Tab bar.** `TabBar` (`src/app/ui/TabBar.tsx`) is a `<nav>` of three buttons, Today, Up next and History, fixed to the bottom of the 430 px app column above the safe area. The current tab is `--fg` with a short `--accent` underline and carries `aria-current="page"`. The others are `--muted`, and a disabled Up next is `--dim`. The app column keeps the bar's height free at its foot, so the bar covers nothing. The bar comes after the footer in the page, so focus reaches it last, where it shows. It shows on This Week, the preview, Progress and a past session, and nowhere else: not in a workout, on the finished screen, on sign-in or setup, or when storage failed.

| Tab     | Opens                                                                      | Current on                                                       |
| ------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Today   | This Week.                                                                 | This Week.                                                       |
| Up next | The next session's preview, as a tap on its tile opens it (`nextPreview`). | That preview. A preview of any other session has no current tab. |
| History | Progress.                                                                  | Progress and a past session.                                     |

Up next is the session Start opens. When the engine refuses the history, it is the week's first tile still to do. With nothing to open, Up next is off. When the week has no tile for the session, Back from its preview returns to This Week without focusing a tile. A preview of another session has no current tab because none of the three screens is on view: Up next names one session, and Today names This Week. The current tab does nothing when pressed. Any other tab moves focus to the new screen's heading, as every screen change does.

**Buttons.** `.btn` is a full-width pill, 52 px tall. `.btn-primary` fills with `--accent` and writes in `--accent-ink`. `.btn-secondary` is outlined in `--line`. A screen shows at most one primary button.

**Focus and targets.** Every control is at least 44 × 44 px (`--touch`). Focus shows a 2 px `--ring` outline. A control flush with its container's edge insets the outline (`outline-offset: -2px`). A heading that takes focus after a screen change shows no outline: it is a landing point, not a control. Hover styles on This Week and the tab bar sit under `@media (hover: hover)`, and reduced motion turns off every transition. In forced colors the next dot and the current tab's underline draw in `CanvasText`, and the primary pill keeps a border.
