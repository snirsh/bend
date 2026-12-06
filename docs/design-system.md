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
| `--border`                                                      | 1 px                     | Every border width.                                                   |
| `--touch`                                                       | 44 px                    | The smallest target for any control.                                  |

Geist is subset to weights 400 to 700, so a light title is weight 400 at a large size. Dimmed text uses `--dim`, never opacity, so it keeps its contrast.
