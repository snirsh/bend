import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { MOVE_VISUAL_IDS, resolveMoveVisual, type MoveVisual, type MoveVisualId } from "../../src/moves/visuals.ts";
import { catalog } from "../../src/plan/plan.ts";

const stills = readdirSync(new URL("../../public/moves/", import.meta.url)).sort();
const still = (id: MoveVisualId, exact: boolean): MoveVisual => ({ id, src: `/moves/${id}.webp`, exact });
const own = (id: MoveVisualId) => still(id, true);
const standIn = (id: MoveVisualId) => still(id, false);
const none: MoveVisual = { id: null, src: null, exact: false };

describe("MOVE_VISUAL_IDS", () => {
  test("names exactly the WebP files in public/moves, once each", () => {
    expect(stills.every((f) => f.endsWith(".webp"))).toBe(true);
    expect<string[]>([...MOVE_VISUAL_IDS].sort()).toEqual(stills.map((f) => f.slice(0, -".webp".length)));
    expect(MOVE_VISUAL_IDS).toHaveLength(18);
  });
});

describe("resolveMoveVisual", () => {
  test.each([...MOVE_VISUAL_IDS])("%s shows its own still", (id) => {
    expect(resolveMoveVisual(id)).toEqual(own(id));
  });

  test("gives every plan move a still that ships", () => {
    const shown = Object.fromEntries(catalog.map((e) => [e.id, resolveMoveVisual(e.id)]));
    expect(shown).toEqual({
      "leg-curl": own("leg-curl"),
      "smith-squat": own("smith-squat"),
      "romanian-deadlift": own("romanian-deadlift"),
      "leg-extensions": own("leg-extensions"),
      "hips-superset": standIn("hip-thrust"),
      "calf-raises": own("calf-raises"),
      "bench-press": own("bench-press"),
      "shoulder-press": own("shoulder-press"),
      flies: standIn("cable-fly"),
      "lat-raises": standIn("cable-lateral-raise"),
      "overhead-triceps": standIn("cable-triceps-pressdown"),
      "cable-kickback": standIn("cable-triceps-pressdown"),
      "close-grip-lat-pulldown": own("close-grip-lat-pulldown"),
      "chest-supported-row": own("chest-supported-row"),
      "close-grip-row": standIn("seated-cable-row"),
      "cable-flies": standIn("cable-fly"),
      shrugs: standIn("seated-cable-row"),
      "ez-curl": own("ez-curl"),
      "preacher-curls": standIn("ez-curl"),
    });
    for (const visual of Object.values(shown)) expect(stills).toContain(`${visual.id}.webp`);
  });

  test.each<[string, MoveVisualId]>([
    ["flies", "cable-fly"],
    ["cable-flies", "cable-fly"],
    ["lat-raises", "cable-lateral-raise"],
    ["overhead-triceps", "cable-triceps-pressdown"],
    ["cable-kickback", "cable-triceps-pressdown"],
    ["close-grip-row", "seated-cable-row"],
    ["shrugs", "seated-cable-row"],
    ["hips-superset", "hip-thrust"],
    ["preacher-curls", "ez-curl"],
  ])("alias %s stands in with %s", (alias, id) => {
    expect(resolveMoveVisual(alias)).toEqual(standIn(id));
  });

  test.each<[string, boolean, MoveVisualId]>([
    ["Bench Press", true, "bench-press"],
    ["  EZ curl ", true, "ez-curl"],
    ["Smith_Squat", true, "smith-squat"],
    ["Hips superset", false, "hip-thrust"],
    ["Preacher Curls", false, "ez-curl"],
  ])("reads the name %p the same as its id", (name, exact, id) => {
    expect(resolveMoveVisual(name)).toEqual(still(id, exact));
  });

  test.each<[string, MoveVisualId]>([
    // A narrower move wins over the broad pattern it overlaps.
    ["lying-hamstring-curl", "leg-curl"],
    ["seated-leg-curls", "leg-curl"],
    ["hammer-curl", "ez-curl"],
    ["incline-dumbbell-curl", "ez-curl"],
    ["leg-extension", "leg-extensions"],
    ["overhead-triceps-extension", "cable-triceps-pressdown"],
    ["rope-pushdown", "cable-triceps-pressdown"],
    ["single-leg-press", "leg-press"],
    ["dumbbell-press", "bench-press"],
    ["push-ups", "bench-press"],
    ["incline-bench-press", "incline-dumbbell-press"],
    ["incline-cable-fly", "cable-fly"],
    ["chest-press", "machine-chest-press"],
    ["overhead-press", "shoulder-press"],
    ["arnold-press", "shoulder-press"],
    ["overhead-squat", "smith-squat"],
    ["wide-grip-lat-pulldown", "close-grip-lat-pulldown"],
    ["pull-ups", "close-grip-lat-pulldown"],
    ["dumbbell-lateral-raise", "cable-lateral-raise"],
    ["cable-glute-kickback", "hip-thrust"],
    ["hip-abduction", "hip-thrust"],
    ["seated-calf-raise", "calf-raises"],
    ["stiff-leg-deadlift", "romanian-deadlift"],
    ["RDL", "romanian-deadlift"],
    ["bulgarian-split-squat", "smith-squat"],
    ["walking-lunges", "smith-squat"],
    ["t-bar-row", "chest-supported-row"],
    ["incline-row", "seated-cable-row"],
    ["barbell-shrug", "seated-cable-row"],
    ["face-pull", "seated-cable-row"],
    ["pec-deck", "cable-fly"],
  ])("custom move %s stands in with %s", (custom, id) => {
    expect(resolveMoveVisual(custom)).toEqual(standIn(id));
  });

  test.each(["", "   ", "plank", "dips", "farmer-carry", "constructor", "__proto__", "toString", "ladder"])("%p has no still", (id) => {
    expect(resolveMoveVisual(id)).toEqual(none);
  });
});
