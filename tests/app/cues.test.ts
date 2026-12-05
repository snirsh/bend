import { describe, expect, test } from "bun:test";
import { EXTRA_CUE_IDS, movementCues, type MovementCue } from "../../src/app/cues.ts";
import { catalog } from "../../src/plan/plan.ts";

const HIP_LINE = "Reduce depth or range if you feel hip discomfort.";
const catalogIds = catalog.map((e) => e.id as string);
const textOf = (cue: MovementCue) => [cue.setup, ...cue.points, cue.mistake];

describe("movement cues", () => {
  test.each([...catalogIds, ...EXTRA_CUE_IDS])("%s has a setup of one or two sentences, two to four points and a mistake", (id) => {
    const cue = movementCues.get(id);
    if (!cue) throw new Error(`no cue for ${id}`);
    expect(cue.setup.split(/(?<=[.!?])\s+/).length).toBeWithin(1, 3);
    expect(cue.points.length).toBeWithin(2, 5);
    expect(new Set(cue.points).size).toBe(cue.points.length);
    expect(cue.mistake.trim()).not.toBe("");
    for (const text of textOf(cue)) expect(text.trim()).not.toBe("");
  });

  test("the extra ids are not in the catalog", () => {
    for (const id of EXTRA_CUE_IDS) expect(catalogIds).not.toContain(id);
  });

  test("no cue exists for an id outside the catalog and the extra list", () => {
    const allowed = new Set<string>([...catalogIds, ...EXTRA_CUE_IDS]);
    expect([...movementCues.keys()].filter((id) => !allowed.has(id))).toEqual([]);
    for (const id of ["synthetic-unknown-move", "constructor", "__proto__", ""]) expect(movementCues.get(id)).toBeUndefined();
  });

  test("the hip line is a point on exactly the squat, Romanian deadlift, leg press and hip thrust, and nothing else mentions hip discomfort", () => {
    const withLine = [...movementCues].filter(([, cue]) => cue.points.includes(HIP_LINE)).map(([id]) => id);
    expect(withLine.sort()).toEqual(["hip-thrust", "leg-press", "romanian-deadlift", "smith-squat"]);
    for (const cue of movementCues.values()) {
      expect(textOf(cue).filter((text) => /hip\s+discomfort/i.test(text))).toEqual(cue.points.includes(HIP_LINE) ? [HIP_LINE] : []);
    }
  });

  test("text has no markup characters, no numbers and no private terms", () => {
    for (const [id, cue] of movementCues) {
      for (const text of textOf(cue)) {
        expect({ id, text, markup: /[<>&"'`{}\\*_[\]#]/.test(text) }).toEqual({ id, text, markup: false });
        expect({ id, text, digits: /\d/.test(text) }).toEqual({ id, text, digits: false });
        expect({ id, text, private: /labr|injur|surg|snir/i.test(text) }).toEqual({ id, text, private: false });
      }
    }
  });
});
