import { describe, expect, test } from "bun:test";
import { parsePlan } from "../src/engine/validate.ts";
import { plan } from "../src/plan/plan.ts";
import { fixturePlan } from "./fixtures/plan.ts";

/** The fixture plan as raw JSON (it has straight and superset blocks), changed by `edit`. */
const raw = (edit: (p: any) => void = () => {}): unknown => {
  const p = JSON.parse(JSON.stringify(fixturePlan));
  edit(p);
  return p;
};

describe("parsePlan", () => {
  test.each([
    ["the shipped plan", plan],
    ["the fixture plan", fixturePlan],
  ])("%s parses from JSON and round-trips equal", (_, value) => {
    expect(parsePlan(JSON.parse(JSON.stringify(value)))).toEqual({ ok: true, plan: value });
  });

  test.each([
    ["null", () => null, /^must be an object with catalog, days, bridgeSwaps/],
    ["a list", () => [], /^must be an object/],
    ["an unknown top-level key", () => raw((p) => (p.minSessions = 3)), /^minSessions: unknown key/],
    ["no bridgeSwaps", () => raw((p) => delete p.bridgeSwaps), /^bridgeSwaps: missing/],
    ["a catalog that is not a list", () => raw((p) => (p.catalog = {})), /^catalog: must be a list/],
    ["an exercise with an unknown key", () => raw((p) => (p.catalog[1].notes = "x")), /^catalog\[1\]\.notes: unknown key/],
    ["an exercise with no sets", () => raw((p) => delete p.catalog[1].sets), /^catalog\[1\]\.sets: missing/],
    ["an empty id", () => raw((p) => (p.catalog[0].id = "")), /^catalog\[0\]\.id: must be a non-empty string/],
    ["a duplicate id", () => raw((p) => (p.catalog[2].id = p.catalog[0].id)), /^catalog\[2\]\.id: duplicate id "bench"/],
    ["an exercise twice in one day", () => raw((p) => p.days.A.blocks.push(p.days.A.blocks[0])), /^days\.A\.blocks\[\d+\]: repeats exercise "/],
    ["a blank name", () => raw((p) => (p.catalog[0].name = " ")), /^catalog\[0\]\.name: must be a non-empty string/],
    ["a NUL in a name", () => raw((p) => (p.catalog[0].name = "Bench\u0000")), /^catalog\[0\]\.name: has a character the database cannot store/],
    ["a lone surrogate in an id", () => raw((p) => (p.catalog[0].id = "bench\ud800")), /^catalog\[0\]\.id: has a character the database cannot store/],
    ["unknown equipment", () => raw((p) => (p.catalog[0].equipment = "kettlebell")), /^catalog\[0\]\.equipment: must be one of barbell/],
    ["an unknown category", () => raw((p) => (p.catalog[0].category = "power")), /^catalog\[0\]\.category: must be one of compound, isolation/],
    ["a rep range from 0", () => raw((p) => (p.catalog[0].repRange.min = 0)), /^catalog\[0\]\.repRange\.min: must be an integer from 1 to 100, got 0/],
    [
      "a rep range from 101",
      () => raw((p) => (p.catalog[0].repRange = { min: 101, max: 120 })),
      /^catalog\[0\]\.repRange\.min: must be an integer from 1 to 100, got 101/,
    ],
    ["a rep range up to 101", () => raw((p) => (p.catalog[0].repRange.max = 101)), /^catalog\[0\]\.repRange\.max: must be an integer from \d+ to 100, got 101/],
    ["a fractional rep range", () => raw((p) => (p.catalog[0].repRange.min = 8.5)), /^catalog\[0\]\.repRange\.min: must be an integer/],
    [
      "a rep range whose max is below its min",
      () => raw((p) => (p.catalog[0].repRange = { min: 10, max: 8 })),
      /^catalog\[0\]\.repRange\.max: must be an integer from 10 to 100, got 8/,
    ],
    ["a rep range with an unknown key", () => raw((p) => (p.catalog[0].repRange.target = 9)), /^catalog\[0\]\.repRange\.target: unknown key/],
    ["zero sets", () => raw((p) => (p.catalog[3].sets = 0)), /^catalog\[3\]\.sets: must be an integer from 1 to 20, got 0/],
    ["21 sets", () => raw((p) => (p.catalog[3].sets = 21)), /^catalog\[3\]\.sets: must be an integer from 1 to 20, got 21/],
    ["fractional sets", () => raw((p) => (p.catalog[3].sets = 2.5)), /^catalog\[3\]\.sets: must be an integer from 1 to 20/],
    ["no day C", () => raw((p) => delete p.days.C), /^days\.C: missing/],
    ["a day D", () => raw((p) => (p.days.D = { letter: "D", blocks: [] })), /^days\.D: unknown key/],
    ["a day whose letter is not its key", () => raw((p) => (p.days.B.letter = "A")), /^days\.B\.letter: must be B, got "A"/],
    ["blocks that are not a list", () => raw((p) => (p.days.A.blocks = null)), /^days\.A\.blocks: must be a list/],
    ["an unknown block kind", () => raw((p) => (p.days.A.blocks[1].kind = "circuit")), /^days\.A\.blocks\[1\]\.kind: must be one of straight, superset/],
    [
      "a straight block on an id not in the catalog",
      () => raw((p) => (p.days.B.blocks[1].exercise = "deadlift")),
      /^days\.B\.blocks\[1\]\.exercise: must be a catalog id, got "deadlift"/,
    ],
    ["a straight block with a second exercise", () => raw((p) => (p.days.B.blocks[1].exercises = ["bench", "row"])), /^days\.B\.blocks\[1\]\.exercises: unknown key/],
    [
      "a superset on an id not in the catalog",
      () => raw((p) => (p.days.C.blocks[0].exercises[1] = "deadlift")),
      /^days\.C\.blocks\[0\]\.exercises\[1\]: must be a catalog id/,
    ],
    [
      "a superset of one exercise twice",
      () => raw((p) => (p.days.C.blocks[0].exercises = ["rdl", "rdl"])),
      /^days\.C\.blocks\[0\]\.exercises: must name two different exercises/,
    ],
    ["a superset of three", () => raw((p) => (p.days.C.blocks[0].exercises = ["rdl", "curl", "row"])), /^days\.C\.blocks\[0\]\.exercises: must hold exactly two/],
    ["a superset of one", () => raw((p) => (p.days.C.blocks[0].exercises = ["rdl"])), /^days\.C\.blocks\[0\]\.exercises: must hold exactly two/],
    ["a bridge swap from an id not in the catalog", () => raw((p) => (p.bridgeSwaps[0].from = "deadlift")), /^bridgeSwaps\[0\]\.from: must be a catalog id/],
    ["a bridge swap to the same exercise", () => raw((p) => (p.bridgeSwaps[0].to = p.bridgeSwaps[0].from)), /^bridgeSwaps\[0\]: from and to must differ/],
    [
      "two bridge swaps to one exercise on a day",
      () => raw((p) => p.bridgeSwaps.push({ from: "bench", to: "curl" })),
      /^days\.A: prescribes exercise "curl" twice in a bridge/,
    ],
    ["a bridge swap with an unknown key", () => raw((p) => (p.bridgeSwaps[0].weeks = 2)), /^bridgeSwaps\[0\]\.weeks: unknown key/],
  ])("rejects %s, naming the path", (_, value, error) => {
    expect(parsePlan(value())).toEqual({ ok: false, error: expect.stringMatching(error) });
  });
});
