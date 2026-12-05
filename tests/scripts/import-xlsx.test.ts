import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PGlite } from "@electric-sql/pglite";
import readXlsxFile from "read-excel-file/node";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import writeXlsxFile from "write-excel-file/node";
import { backup, type Backup } from "../../scripts/backup.ts";
import { main, planImport, type Cell, type Plan, type Workbook } from "../../scripts/import-xlsx.ts";
import type { Db } from "../../server/db.ts";
import { migratedPglite, pgliteDb } from "../db/harness.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const NOW = new Date();
const ENV = { BEND_IMPORT_DATABASE_URL: "postgres://synthetic:none@127.0.0.1:9/none" };

// ---- The synthetic spreadsheet ----

const at = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
const REF = [1, 2, 3, 4, 5].map((n) => `c0ffee0${n}-5eed-4000-8000-00000000000${n}`) as [string, string, string, string, string];
const [PRESS, CURL, ROW] = ["Synthetic press", "Synthetic DB curl", "Synthetic row"] as const;

/**
 * Sessions: two title rows and a blank row above the header in row 4, column A empty, rows out of date order (row 8 is
 * after row 9), a blank row, an "Intro" session, and a Total reps of 99 where the sets add up to 34.
 * Sets: the header in row 2 with its columns in another order. Synthetic DB curl is 24, 24, 26 combined, then 12.
 */
const fixture = (date: (iso: string) => unknown): Record<string, unknown[][]> => {
  const set = (ref: string, iso: string, workout: string, exercise: string, setNo: number, reps: number | null, weight: number | null, done: string) => [
    null,
    ref,
    exercise,
    setNo,
    reps,
    weight,
    done,
    workout,
    date(iso),
  ];
  const s1 = (exercise: string, setNo: number, reps: number | null, weight: number | null, done = "Yes") =>
    set(REF[0], "2026-01-05", "A", exercise, setNo, reps, weight, done);
  const s2 = (exercise: string, setNo: number, reps: number | null, weight: number | null, done = "Yes") =>
    set(REF[1], "2026-01-07", "B", exercise, setNo, reps, weight, done);
  const s3 = (exercise: string, setNo: number, reps: number | null, weight: number | null, done = "Yes") =>
    set(REF[2], "2026-01-09", "C", exercise, setNo, reps, weight, done);
  const s4 = (exercise: string, setNo: number, reps: number | null, weight: number | null, done = "Yes") =>
    set(REF[3], "2026-01-12", "Intro", exercise, setNo, reps, weight, done);
  const s5 = (exercise: string, setNo: number, reps: number | null, weight: number | null, done = "Yes") =>
    set(REF[4], "2026-01-14", "A", exercise, setNo, reps, weight, done);
  return {
    Sessions: [
      [null, "Synthetic training log"],
      [null, "Synthetic export notes"],
      [],
      [null, "Date", "Workout", "Done sets", "Total reps", "Recovery", "Notes", "Session ID"],
      [null, date("2026-01-05"), "A", 4, 36, "Synthetic recovery good", null, REF[0]],
      [null, date("2026-01-07"), "B", 3, 99, null, "Synthetic note two", REF[1]],
      [null, null, null, null, null, null, null, null],
      [null, date("2026-01-12"), "Intro", null, null, null, null, REF[3]],
      [null, date("2026-01-09"), "C", 3, 22, null, null, REF[2]],
      [null, date("2026-01-14"), "A", 2, 19, null, null, REF[4]],
    ],
    Sets: [
      [null, "Synthetic sets"],
      [null, "Session ID", "Exercise", "Set", "Reps", "Weight (kg)", "Done", "Workout", "Date"],
      s1(PRESS, 1, 8, 55),
      s1(PRESS, 2, 8, 55),
      s1(CURL, 1, 10, 24),
      s1(CURL, 2, 10, 24),
      s2(ROW, 1, 12, 12.5),
      s2(ROW, 2, 12, 12.5),
      s2(ROW, 3, null, null, "No"),
      s2(CURL, 1, 10, 24),
      [],
      s3(CURL, 1, 8, 26),
      s3(CURL, 2, 8, 26),
      s3(PRESS, 1, 6, 57.5),
      s4(PRESS, 1, 10, 45),
      s4(PRESS, 2, null, null, "No"),
      s5(CURL, 1, 10, 12),
      s5(CURL, 2, 9, 12),
      s5(CURL, 3, null, 12, "No"),
    ],
    Progress: [[null, "Synthetic progress"]],
  };
};
const MAP = { [PRESS]: "synthetic-press", [CURL]: { id: "synthetic-curl" } };

/** A second spreadsheet with six validation errors and nothing else wrong. */
const BAD_REF = "c0ffee10-5eed-4000-8000-000000000010";
const invalid = (date: (iso: string) => unknown): Record<string, unknown[][]> => ({
  Sessions: [
    [null, "Date", "Workout", "Done sets", "Total reps", "Recovery", "Notes", "Session ID"],
    [null, date("2026-02-02"), "A", null, null, null, null, BAD_REF],
    [null, "2026-02-04", "B", null, null, null, null, "not-a-uuid"],
  ],
  Sets: [
    [null, "Date", "Workout", "Exercise", "Set", "Weight (kg)", "Reps", "Done", "Session ID"],
    [null, date("2026-02-02"), "A", PRESS, 1, 50, 5, "Maybe", BAD_REF],
    [null, date("2026-02-02"), "A", PRESS, 2, null, 5, "Yes", BAD_REF],
    [null, date("2026-02-02"), "A", PRESS, 3, -5, 5, "Yes", BAD_REF],
    [null, date("2026-02-02"), "A", PRESS, 1, 50, 5, "Yes", "c0ffee99-5eed-4000-8000-000000000099"],
  ],
});

/** Nothing from a spreadsheet may reach stdout or stderr. */
const FORBIDDEN = ["Synthetic", "synthetic-", "Intro", "not-a-uuid", "2026-01-", "2026-02-", ...REF, BAD_REF, "c0ffee99"];
const WEIGHTS = ["55", "57.5", "45", "24", "26", "12.5", "12", "50"];
const SUMMARY_LABELS = [
  "sessions in file",
  "would insert",
  "already present",
  "sets in file",
  "sets done",
  "sets not done",
  "sessions A",
  "sessions B",
  "sessions C",
  "non-rotation sessions",
  "unmapped exercise names",
  "possible_per_hand flags",
  "derived-total mismatches",
  "not-done sets with weight or reps",
  "validation errors",
];

const expectNoLeak = (out: readonly string[], err: readonly string[]): void => {
  // Every stdout line is a known label and a count.
  const labels = out.map((line) => line.replace(/: (?:\d+|not checked \(offline\))$/, ""));
  expect(labels.filter((l) => !SUMMARY_LABELS.includes(l) && l !== "inserted" && l !== "skipped (already present)")).toEqual([]);
  const text = [...out, ...err].join("\n");
  for (const s of FORBIDDEN) expect(text).not.toContain(s);
  for (const w of WEIGHTS) expect(text).not.toMatch(new RegExp(`(?<![\\w.-])${w.replace(".", "\\.")}(?![\\w.])`));
};

/** The fixture's summary, counted by hand: 16 sets, 13 done; curl rows 17 and 18 look per hand; Intro is not A, B or C. */
const fixtureSummary = (wouldInsert: number | string, alreadyPresent: number | string) => [
  "sessions in file: 5",
  `would insert: ${wouldInsert}`,
  `already present: ${alreadyPresent}`,
  "sets in file: 16",
  "sets done: 13",
  "sets not done: 3",
  "sessions A: 2",
  "sessions B: 1",
  "sessions C: 1",
  "non-rotation sessions: 1",
  "unmapped exercise names: 1",
  "possible_per_hand flags: 2",
  "derived-total mismatches: 1",
  "not-done sets with weight or reps: 1",
  "validation errors: 0",
];
const OFFLINE = "not checked (offline)";
const HINT = "Pass --report <file>, outside the repository, to list the rows behind these counts.";

// ---- planImport ----

const SESSION_HEADER: Cell[] = [null, "Date", "Workout", "Done sets", "Total reps", "Recovery", "Notes", "Session ID"];
const SET_HEADER: Cell[] = [null, "Date", "Workout", "Exercise", "Set", "Weight (kg)", "Reps", "Done", "Session ID"];

describe("planImport", () => {
  const ref = (n: number) => `c0ffee00-5eed-4000-8000-${String(n).padStart(12, "0")}`;
  type Entry = readonly [exercise: string, weight: number | null, reps: number | null, done?: string];
  /** One A session a day from 2026-03-01 per entry, headers in row 1, so the first set is in Sets row 2. */
  const book = (sessions: readonly (readonly Entry[])[]): Workbook => {
    const date = (i: number) => at(`2026-03-${String(i + 1).padStart(2, "0")}`);
    return {
      Sessions: [SESSION_HEADER, ...sessions.map((_, i): Cell[] => [null, date(i), "A", null, null, null, null, ref(i)])],
      Sets: [
        SET_HEADER,
        ...sessions.flatMap((entries, i) => {
          const count = new Map<string, number>();
          return entries.map(([exercise, weight, reps, done = "Yes"]): Cell[] => {
            count.set(exercise, (count.get(exercise) ?? 0) + 1);
            return [null, date(i), "A", exercise, count.get(exercise)!, weight, reps, done, ref(i)];
          });
        }),
      ],
    };
  };
  const suspects = (plan: Plan) => plan.flags.flatMap((f) => (f.kind === "possible_per_hand" ? [[f.row, f.rule, f.against]] : []));
  const bases = (plan: Plan) => plan.sessions.map((s) => s.sets.map((x) => x.weightBasis));

  test("sessions on the same date keep their sheet order, whatever their ids", () => {
    const [late, early] = [ref(9), ref(1)];
    const plan = planImport(
      {
        Sessions: [SESSION_HEADER, [null, at("2026-03-01"), "A", null, null, null, null, late], [null, at("2026-03-01"), "B", null, null, null, null, early]],
        Sets: [SET_HEADER],
      },
      new Map(),
    );
    expect(plan.sessions.map((s) => [s.row, s.ref])).toEqual([
      [2, late],
      [3, early],
    ]);
  });

  test("finds each sheet's header by its labels at any row, maps columns by label, and orders sessions by date then row", () => {
    const plan = planImport(fixture(at) as unknown as Workbook, new Map());
    expect(plan.errors).toEqual([]);
    expect(plan.sessions.map((s) => [s.row, s.ref, s.date, s.label, s.letter])).toEqual([
      [5, REF[0], "2026-01-05", "A", "A"],
      [6, REF[1], "2026-01-07", "B", "B"],
      [9, REF[2], "2026-01-09", "C", "C"],
      [8, REF[3], "2026-01-12", "Intro", null],
      [10, REF[4], "2026-01-14", "A", "A"],
    ]);
    expect(plan.sessions[1]!.sets.map((x) => [x.row, x.exerciseName, x.setNo, x.weight, x.reps, x.done])).toEqual([
      [7, ROW, 1, 12.5, 12, true],
      [8, ROW, 2, 12.5, 12, true],
      [9, ROW, 3, null, null, false],
      [10, CURL, 1, 24, 10, true],
    ]);
    expect(plan.rows).toEqual({ Sessions: 5, Sets: 16 });
  });

  test("median rule: a done dumbbell set at or under 0.6 of its exercise's median done weight", () => {
    const plan = planImport(
      book([
        [
          [CURL, 24, 10],
          [CURL, 24, 10],
        ],
        [[CURL, 24, 10]],
        [
          [CURL, 26, 8],
          [CURL, 26, 8],
        ],
        [
          [CURL, 12, 10],
          [CURL, 12, 9],
        ],
      ]),
      new Map(),
    );
    // Median of 12, 12, 24, 24, 24, 26, 26 is 24, and 12 <= 14.4. The jump from 26 to 12 points at the same sets.
    expect(suspects(plan)).toEqual([
      [7, "median", 24],
      [8, "median", 24],
    ]);
    expect(bases(plan)).toEqual([["combined", "combined"], ["combined"], ["combined", "combined"], [null, null]]);
  });

  test("jump rule: the lower of two consecutive sessions whose top weights differ by 1.8 or more, either way", () => {
    // Median 20, so nothing is at or under 12; 20 to 36 is exactly 1.8, so the second session's set is suspect.
    expect(suspects(planImport(book([[[CURL, 20, 10]], [[CURL, 20, 10]], [[CURL, 36, 10]]]), new Map()))).toEqual([[3, "jump", 36]]);
    // Down instead of up: median 20, so nothing is at or under 12, and the later, lower session is suspect.
    expect(
      suspects(
        planImport(
          book([
            [[CURL, 36, 10]],
            [
              [CURL, 20, 10],
              [CURL, 18, 10],
            ],
          ]),
          new Map(),
        ),
      ),
    ).toEqual([
      [3, "jump", 36],
      [4, "jump", 36],
    ]);
    // 35 / 20 = 1.75: no suspect.
    expect(suspects(planImport(book([[[CURL, 20, 10]], [[CURL, 35, 10]]]), new Map()))).toEqual([]);
  });

  test("a weight or ratio exactly on the line is suspect, though floating point lands a hair off it", () => {
    // 0.6 * 24 is 14.399999999999999. The jump from 24 to 14.4 is under 1.8, so only the median rule can catch it.
    expect(suspects(planImport(book([[[CURL, 24, 10]], [[CURL, 24, 10]], [[CURL, 14.4, 10]]]), new Map()))).toEqual([[4, "median", 24]]);
    // 16.2 / 9 is 1.7999999999999998. The median is 12.6, so only the jump rule can catch it.
    expect(suspects(planImport(book([[[CURL, 9, 10]], [[CURL, 16.2, 10]]]), new Map()))).toEqual([[2, "jump", 16.2]]);
  });

  test("names mapped to one catalog id are one exercise to the per-hand rules", () => {
    const sessions = book([[[CURL, 24, 10]], [[CURL, 24, 10]], [["Synthetic dumbbell curl", 12, 10]]]);
    // Apart, the 12 is the median of its own name.
    expect(suspects(planImport(sessions, new Map()))).toEqual([]);
    const map = new Map([CURL, "Synthetic dumbbell curl"].map((name) => [name, { id: "synthetic-curl", dumbbell: null }]));
    expect(suspects(planImport(sessions, map))).toEqual([[4, "median", 24]]);
  });

  test("a name as written that equals some catalog id is another exercise to the per-hand rules", () => {
    // Two sessions of a mapped curl at 24, then an unmapped exercise whose name is that curl's catalog id, at 12.
    const sessions = book([[[CURL, 24, 10]], [[CURL, 24, 10]], [["synthetic-curl", 12, 10]]]);
    const map = new Map([
      [CURL, { id: "synthetic-curl", dumbbell: null }],
      ["synthetic-curl", { id: null, dumbbell: true }],
    ]);
    expect(suspects(planImport(sessions, map))).toEqual([]);
  });

  test("only dumbbell exercises are suspected, and a dumbbell set keeps 'combined' unless suspect, done or not", () => {
    const plan = planImport(book([[[PRESS, 100, 5]], [[PRESS, 40, 5]], [[CURL, 20, null, "No"]]]), new Map());
    expect(suspects(plan)).toEqual([]);
    expect(bases(plan)).toEqual([[null], [null], ["combined"]]);
  });

  test("the map can make a name a dumbbell exercise or not, and gives the catalog id", () => {
    const map = new Map([
      ["Synthetic cable fly", { id: null, dumbbell: true }],
      ["Synthetic DB row", { id: "synthetic-db-row", dumbbell: false }],
    ]);
    const plan = planImport(
      book([
        [
          ["Synthetic cable fly", 10, 10],
          ["Synthetic DB row", 20, 10],
          ["Synthetic dumbbells press", 30, 10],
        ],
      ]),
      map,
    );
    expect(plan.sessions[0]!.sets.map((x) => [x.exerciseName, x.exerciseId, x.weightBasis])).toEqual([
      ["Synthetic cable fly", null, "combined"],
      ["Synthetic DB row", "synthetic-db-row", null],
      ["Synthetic dumbbells press", null, "combined"],
    ]);
    expect(plan.unmappedNames).toEqual(["Synthetic cable fly", "Synthetic dumbbells press"]);
  });

  test("exercise_order is the order each exercise first appears in its session, in Sets row order", () => {
    const plan = planImport(
      book([
        [
          [CURL, 20, 10],
          [PRESS, 50, 5],
          [CURL, 20, 10],
          [ROW, 30, 10],
          [PRESS, 50, 5],
        ],
        [
          [PRESS, 50, 5],
          [CURL, 20, 10],
        ],
      ]),
      new Map(),
    );
    expect(plan.sessions.map((s) => s.sets.map((x) => [x.exerciseName, x.exerciseOrder, x.setNo]))).toEqual([
      [
        [CURL, 1, 1],
        [PRESS, 2, 1],
        [CURL, 1, 2],
        [ROW, 3, 1],
        [PRESS, 2, 2],
      ],
      [
        [PRESS, 1, 1],
        [CURL, 2, 1],
      ],
    ]);
  });

  // One valid session in Sessions row 2 with one valid set in Sets row 2; each case breaks something.
  const R = ref(1);
  type Edit = (sessions: Cell[][], sets: Cell[][]) => void;
  test.each<[string, Edit, [string, number | null, string | null, string][]]>([
    ["a date that is text", (s) => (s[1]![1] = "2026-03-01"), [["Sessions", 2, "Date", "not a date"]]],
    [
      "an empty Session ID",
      (s) => (s[1]![7] = null),
      [
        ["Sessions", 2, "Session ID", "empty"],
        ["Sets", 2, "Session ID", "not in Sessions"],
      ],
    ],
    ["a Session ID that is not a uuid", (s, x) => ((s[1]![7] = "session-1"), (x[1]![8] = "session-1")), [["Sessions", 2, "Session ID", "not a uuid"]]],
    ["a duplicate Session ID", (s) => s.push([null, at("2026-03-02"), "B", null, null, null, null, R]), [["Sessions", 3, "Session ID", "duplicate"]]],
    [
      "a Session ID repeated in capitals",
      (s) => s.push([null, at("2026-03-02"), "B", null, null, null, null, R.toUpperCase()]),
      [["Sessions", 3, "Session ID", "duplicate"]],
    ],
    ["a set whose Session ID is its session's in capitals", (_, x) => (x[1]![8] = R.toUpperCase()), []],
    ["Done sets above 0 and no rows in Sets", (s, x) => ((s[1]![3] = 2), x.splice(1)), [["Sessions", 2, "Done sets", "more than the done rows in Sets"]]],
    ["Done sets typed as text above 0 and no rows in Sets", (s, x) => ((s[1]![3] = "2"), x.splice(1)), [["Sessions", 2, "Done sets", "more than the done rows in Sets"]]],
    [
      "a repeated Sets header label, without also blaming every session for having no sets",
      (s, x) => ((s[1]![3] = 1), (x[0] = [...SET_HEADER, "Weight (kg)"]), x[1]!.push(40)),
      [["Sets", 1, "Weight (kg)", "header label repeated"]],
    ],
    [
      "Done sets above 0 and only a not-done row in Sets",
      (s, x) => ((s[1]![3] = 1), (x[1]![5] = null), (x[1]![6] = null), (x[1]![7] = "No")),
      [["Sessions", 2, "Done sets", "more than the done rows in Sets"]],
    ],
    ["Done sets written with a decimal comma", (s) => (s[1]![3] = "2,0"), [["Sessions", 2, "Done sets", "not a whole number from 0 to 2147483647"]]],
    ["Done sets 0 and no rows in Sets", (s, x) => ((s[1]![3] = 0), x.splice(1)), []],
    ["blank Done sets and no rows in Sets", (_, x) => x.splice(1), []],
    ["a header label repeated", (_, x) => ((x[0] = [...SET_HEADER, "Weight (kg)"]), x[1]!.push(40)), [["Sets", 1, "Weight (kg)", "header label repeated"]]],
    ["an empty Workout", (s) => (s[1]![2] = " "), [["Sessions", 2, "Workout", "empty"]]],
    ["a note with a lone surrogate", (s) => (s[1]![6] = "Synthetic \uD800 note"), [["Sessions", 2, "Notes", "has a character the database cannot store"]]],
    ["a set whose session is not in Sessions", (_, x) => (x[1]![8] = ref(9)), [["Sets", 2, "Session ID", "not in Sessions"]]],
    ["a set dated off its session", (_, x) => (x[1]![1] = at("2026-03-02")), [["Sets", 2, "Date", "differs from its session"]]],
    ["a set date that is a number", (_, x) => (x[1]![1] = 46082), [["Sets", 2, "Date", "not a date"]]],
    [
      "a time-only date (7:30 reads as 30 December 1899) on both sheets",
      (s, x) => ((s[1]![1] = new Date(Date.UTC(1899, 11, 30, 7, 30))), (x[1]![1] = new Date(Date.UTC(1899, 11, 30, 7, 30)))),
      [
        ["Sessions", 2, "Date", "not a date"],
        ["Sets", 2, "Date", "not a date"],
      ],
    ],
    ["a set under another Workout", (_, x) => (x[1]![2] = "B"), [["Sets", 2, "Workout", "differs from its session"]]],
    ["an empty exercise name", (_, x) => (x[1]![3] = null), [["Sets", 2, "Exercise", "empty"]]],
    ["an exercise name with U+0000", (_, x) => (x[1]![3] = "Synthetic\u0000press"), [["Sets", 2, "Exercise", "has a character the database cannot store"]]],
    ["Set 0", (_, x) => (x[1]![4] = 0), [["Sets", 2, "Set", "not a whole number from 1"]]],
    ["Set 1.5", (_, x) => (x[1]![4] = 1.5), [["Sets", 2, "Set", "not a whole number from 1"]]],
    ["a duplicate set", (_, x) => x.push([...x[1]!]), [["Sets", 3, "Set", "duplicate"]]],
    ["Done that is not Yes or No", (_, x) => (x[1]![7] = "Done"), [["Sets", 2, "Done", "not Yes or No"]]],
    ["a done set with no weight", (_, x) => (x[1]![5] = null), [["Sets", 2, "Weight (kg)", "blank on a done set"]]],
    ["a done set with no reps", (_, x) => (x[1]![6] = null), [["Sets", 2, "Reps", "blank on a done set"]]],
    ["a weight of 0", (_, x) => (x[1]![5] = 0), [["Sets", 2, "Weight (kg)", "not a number above 0"]]],
    ["a weight that is text", (_, x) => (x[1]![5] = "50"), [["Sets", 2, "Weight (kg)", "not a number above 0"]]],
    ["an infinite weight", (_, x) => (x[1]![5] = Infinity), [["Sets", 2, "Weight (kg)", "not a number above 0"]]],
    ["reps of 5.5", (_, x) => (x[1]![6] = 5.5), [["Sets", 2, "Reps", "not a whole number from 0 to 2147483647"]]],
    ["reps of 2^31", (_, x) => (x[1]![6] = 2 ** 31), [["Sets", 2, "Reps", "not a whole number from 0 to 2147483647"]]],
    ["reps of -1", (_, x) => (x[1]![6] = -1), [["Sets", 2, "Reps", "not a whole number from 0 to 2147483647"]]],
    ["a set not done that keeps its weight and reps", (_, x) => (x[1]![7] = " no "), []],
    ["Done in capitals", (_, x) => (x[1]![7] = "YES"), []],
  ])("%s", (_name, edit, expected) => {
    const sessions: Cell[][] = [SESSION_HEADER, [null, at("2026-03-01"), "A", null, null, null, null, R]];
    const sets: Cell[][] = [SET_HEADER, [null, at("2026-03-01"), "A", PRESS, 1, 50, 5, "Yes", R]];
    edit(sessions, sets);
    expect(planImport({ Sessions: sessions, Sets: sets }, new Map()).errors.map((e) => [e.sheet, e.row, e.column, e.problem])).toEqual(expected);
  });

  test("a missing sheet or header row is an error", () => {
    const sessions: Cell[][] = [SESSION_HEADER, [null, at("2026-03-01"), "A", null, null, null, null, R]];
    expect(planImport({ Sessions: sessions }, new Map()).errors.map((e) => [e.sheet, e.row, e.problem])).toEqual([["Sets", null, "sheet missing"]]);
    const misnamed = [[null, "Date", "Workout", "Done sets", "Total reps", "Recovery", "Notes", "Session id"], ...sessions.slice(1)];
    expect(planImport({ Sessions: misnamed, Sets: [SET_HEADER] }, new Map()).errors.map((e) => [e.sheet, e.row, e.problem])).toEqual([
      ["Sessions", null, "header row missing"],
    ]);
  });

  test("a Session ID is read in lower case, so a set joins its session whatever the case", () => {
    const plan = planImport(
      {
        Sessions: [SESSION_HEADER, [null, at("2026-03-01"), "A", null, null, null, null, R.toUpperCase()]],
        Sets: [SET_HEADER, [null, at("2026-03-01"), "A", PRESS, 1, 50, 5, "Yes", R]],
      },
      new Map(),
    );
    expect(plan.errors).toEqual([]);
    expect(plan.sessions.map((s) => [s.ref, s.sets.length])).toEqual([[R, 1]]);
  });

  test("Done sets and Total reps typed as text are compared as numbers", () => {
    const plan = planImport(
      {
        Sessions: [SESSION_HEADER, [null, at("2026-03-01"), "A", "1", "5", null, null, R]],
        Sets: [SET_HEADER, [null, at("2026-03-01"), "A", PRESS, 1, 50, 5, "Yes", R]],
      },
      new Map(),
    );
    expect([plan.errors, plan.flags]).toEqual([[], []]);
  });

  test("Done sets above the done rows blocks, below them is flagged, and Total reps counts done reps alone", () => {
    const sheets = (doneSets: number): Workbook => ({
      Sessions: [SESSION_HEADER, [null, at("2026-03-01"), "A", doneSets, 10, null, null, R]],
      Sets: [
        SET_HEADER,
        [null, at("2026-03-01"), "A", PRESS, 1, 50, 5, "Yes", R],
        [null, at("2026-03-01"), "A", PRESS, 2, 50, 5, "Yes", R],
        [null, at("2026-03-01"), "A", PRESS, 3, 50, 7, "No", R],
      ],
    });
    const mismatches = (plan: Plan) => plan.flags.filter((f) => f.kind === "derived_total_mismatch");
    const matching = planImport(sheets(2), new Map());
    expect([matching.errors, mismatches(matching)]).toEqual([[], []]);
    // A done set missing from Sets would be missing for good once the session is sealed.
    const short = planImport(sheets(3), new Map());
    expect(short.errors.map((e) => [e.row, e.column, e.problem])).toEqual([[2, "Done sets", "more than the done rows in Sets"]]);
    const over = planImport(sheets(1), new Map());
    expect(over.errors).toEqual([]);
    expect(mismatches(over)).toEqual([
      { kind: "derived_total_mismatch", sheet: "Sessions", row: 2, ref: R, doneSets: 1, derivedDoneSets: 2, totalReps: 10, derivedTotalReps: 10 },
    ]);
  });

  test("a date in a text column is its calendar date in every time zone", () => {
    const zone = process.env.TZ;
    const day = at("2026-03-01");
    try {
      for (const tz of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
        process.env.TZ = tz;
        const plan = planImport(
          { Sessions: [SESSION_HEADER, [null, day, day, null, null, day, day, R]], Sets: [SET_HEADER, [null, day, day, PRESS, 1, 50, 5, "Yes", R]] },
          new Map(),
        );
        expect({ tz, sessions: plan.sessions.map((s) => [s.label, s.recovery, s.note]) }).toEqual({ tz, sessions: [["2026-03-01", "2026-03-01", "2026-03-01"]] });
      }
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

// ---- The CLI ----

let dir: string;
let book: string;
let bad: string;
let mapFile: string;
/** One session that declares a done set, and a Sets sheet with none. */
let setless: string;
/** Only a Sessions sheet. */
let sessionsOnly: string;
/** One session whose Notes has outer spaces and line breaks and whose Recovery is only spaces. */
let spaced: string;
const SPACED_NOTE = "  Synthetic indented note\nsecond line\n";
/** What bun scripts/backup.ts writes, from an empty database, exported at NOW. */
let realBackup: Backup;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "bend-import-"));
  const xlsx = (name: string, sheets: Record<string, unknown[][]>) => {
    const path = join(dir, name);
    return writeXlsxFile(Object.entries(sheets).map(([sheet, data]) => ({ sheet, data: data as never })))
      .toFile(path)
      .then(() => path);
  };
  const cell = (iso: string) => ({ value: at(iso), format: "yyyy-mm-dd" });
  book = await xlsx("history.xlsx", fixture(cell));
  bad = await xlsx("invalid.xlsx", invalid(cell));
  const session = (doneSets: number | null) => [null, cell("2026-01-05"), "A", doneSets, null, null, null, REF[0]];
  setless = await xlsx("setless.xlsx", { Sessions: [SESSION_HEADER, session(1)], Sets: [SET_HEADER] });
  sessionsOnly = await xlsx("sessions-only.xlsx", { Sessions: [SESSION_HEADER, session(null)] });
  spaced = await xlsx("spaced.xlsx", {
    Sessions: [SESSION_HEADER, [null, cell("2026-01-05"), "A", 1, 5, "   ", SPACED_NOTE, REF[0]]],
    Sets: [SET_HEADER, [null, cell("2026-01-05"), "A", PRESS, 1, 50, 5, "Yes", REF[0]]],
  });
  mapFile = join(dir, "map.json");
  writeFileSync(mapFile, JSON.stringify(MAP));
  const pg = await migratedPglite();
  realBackup = await backup(pgliteDb(pg, "bend_app"), NOW.toISOString());
  await pg.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let reports = 0;
const freshReport = () => join(dir, `report-${++reports}.json`);
/** `files` zipped to a new file with `entry`'s deflate data broken: a first byte of 0xFF is a block type deflate lacks. */
const withCorruptEntry = (files: Record<string, Uint8Array>, entry: string): string => {
  const archive = zipSync(files);
  const name = new TextEncoder().encode(entry);
  const view = new DataView(archive.buffer, archive.byteOffset);
  let at = 0;
  while (!(view.getUint32(at, true) === 0x04034b50 && archive.subarray(at + 30, at + 30 + name.length).every((b, i) => b === name[i]))) at++;
  expect(view.getUint16(at + 8, true)).toBe(8); // deflated
  archive[at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true)] = 0xff;
  expect(() => unzipSync(archive)).toThrow();
  const path = join(dir, `corrupt-${++reports}.xlsx`);
  writeFileSync(path, archive);
  return path;
};
const backupFile = (content: string, mtime = NOW): string => {
  const path = join(dir, `backup-${++reports}.json`);
  writeFileSync(path, content);
  utimesSync(path, mtime, mtime);
  return path;
};
const goodBackup = (mtime = NOW) => backupFile(JSON.stringify(realBackup), mtime);
/** The real backup with `fields` replaced. An undefined field is left out of the file. */
const backupWith = (fields: Record<string, unknown>) => backupFile(JSON.stringify({ ...realBackup, ...fields }));

/** Runs the CLI in-process with `db` behind BEND_IMPORT_DATABASE_URL, and checks its output leaks nothing. */
const run = async (args: readonly string[], options: { db?: Db; env?: Record<string, string>; now?: () => Date } = {}) => {
  const env = options.env ?? ENV;
  const out: string[] = [];
  const err: string[] = [];
  let connected = 0;
  const code = await main(args, env, {
    connect: (url) => {
      connected++;
      expect(url).toBe(ENV.BEND_IMPORT_DATABASE_URL);
      if (!options.db) throw new Error("this run has no database");
      return options.db;
    },
    now: options.now ?? (() => NOW),
    print: (line) => out.push(line),
    warn: (line) => err.push(line),
  });
  expectNoLeak(out, err);
  return { code, out, err, connected };
};

const counts = async (pg: PGlite) =>
  (await pg.query<{ sessions: number; sets: number }>("select (select count(*) from sessions)::int as sessions, (select count(*) from session_sets)::int as sets"))
    .rows[0];

describe("a dry run", () => {
  test("offline, it prints the counts only and never connects", async () => {
    expect(await run([book, "--offline", "--map", mapFile])).toEqual({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE), err: [HINT], connected: 0 });
    // --dry-run is the default, and saying it changes nothing.
    expect((await run([book, "--dry-run", "--offline", "--map", mapFile])).out).toEqual(fixtureSummary(OFFLINE, OFFLINE));
  });

  test("as a real process, its stdout holds the counts only", () => {
    const proc = Bun.spawnSync({
      cmd: [process.execPath, "scripts/import-xlsx.ts", book, "--offline", "--map", mapFile],
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? "" },
    });
    const out = proc.stdout.toString().trimEnd().split("\n");
    const err = proc.stderr.toString().trimEnd().split("\n");
    expectNoLeak(out, err);
    expect({ code: proc.exitCode, out, err }).toEqual({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE), err: [HINT] });
  });

  test("online, it looks the sessions up as bend_app in an empty database", async () => {
    const pg = await migratedPglite();
    const result = await run([book, "--map", mapFile], { db: pgliteDb(pg, "bend_app") });
    expect(await counts(pg)).toEqual({ sessions: 0, sets: 0 });
    await pg.close();
    expect(result).toEqual({ code: 0, out: fixtureSummary(5, 0), err: [HINT], connected: 1 });
  });

  test("without BEND_IMPORT_DATABASE_URL it needs --offline", async () => {
    expect(await run([book], { env: {} })).toMatchObject({ code: 2, err: [expect.stringContaining("BEND_IMPORT_DATABASE_URL")], connected: 0 });
  });

  test("--report writes the detail to a new file only its owner can read, with each flag's sheet and row", async () => {
    const report = freshReport();
    expect(await run([book, "--offline", "--map", mapFile, "--report", report])).toMatchObject({ code: 0, err: [] });
    expect(statSync(report).mode & 0o777).toBe(0o600);
    const json = JSON.parse(readFileSync(report, "utf8"));
    expect(json.summary).toEqual(
      Object.fromEntries(
        fixtureSummary(OFFLINE, OFFLINE)
          .map((l) => l.split(": "))
          .map(([k, v]) => [k, /^\d+$/.test(v!) ? Number(v) : v]),
      ),
    );
    expect(json.errors).toEqual([]);
    expect(json.flags).toEqual([
      { kind: "derived_total_mismatch", sheet: "Sessions", row: 6, ref: REF[1], doneSets: 3, derivedDoneSets: 3, totalReps: 99, derivedTotalReps: 34 },
      { kind: "non_rotation_label", sheet: "Sessions", row: 8, ref: REF[3], label: "Intro" },
      { kind: "possible_per_hand", sheet: "Sets", row: 17, ref: REF[4], exercise: CURL, weight: 12, rule: "median", against: 24 },
      { kind: "possible_per_hand", sheet: "Sets", row: 18, ref: REF[4], exercise: CURL, weight: 12, rule: "median", against: 24 },
      // Not done, but logged with a weight: flagged, and stored as written.
      { kind: "not_done_with_values", sheet: "Sets", row: 19, ref: REF[4], exercise: CURL, weight: 12, reps: null },
    ]);
    expect(json.unmappedNames).toEqual([ROW]);
    expect(json.sessions).toEqual([5, 6, 9, 8, 10].map((row, i) => ({ ref: [REF[0], REF[1], REF[2], REF[3], REF[4]][i], sheet: "Sessions", row, status: "unchecked" })));
  });

  test("it reads Sessions and Sets only, so an unreadable Progress sheet changes nothing", async () => {
    // The workbook still lists Progress (sheet3), but the archive no longer holds its file under that name.
    const raw = readFileSync(book).toString("latin1");
    expect(raw.split("xl/worksheets/sheet3.xml").length - 1).toBe(2);
    const broken = join(dir, "progress-gone.xlsx");
    writeFileSync(broken, Buffer.from(raw.replaceAll("xl/worksheets/sheet3.xml", "xl/worksheets/sheetX.xml"), "latin1"));
    await expect(readXlsxFile(broken)).rejects.toThrow();
    expect(await run([broken, "--offline", "--map", mapFile])).toEqual({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE), err: [HINT], connected: 0 });
  });

  // read-excel-file reads only date1904="1" as the 1904 date system, so "true" would shift every date by 1462 days.
  test.each([
    [
      "true",
      { code: 2, out: [], err: ["Refusing to read the input file: it marks its 1904 date system in a form the reader misreads. Save it again from Excel or Sheets."] },
    ],
    ["false", { code: 0, out: fixtureSummary(OFFLINE, OFFLINE), err: [HINT] }],
  ])('a workbook marked date1904="%s"', async (value, expected) => {
    const files = unzipSync(readFileSync(book));
    const workbookXml = strFromU8(files["xl/workbook.xml"]!);
    expect(workbookXml).toContain("<workbookPr/>");
    files["xl/workbook.xml"] = strToU8(workbookXml.replace("<workbookPr/>", `<workbookPr date1904="${value}"/>`));
    const marked = join(dir, `date1904-${value}.xlsx`);
    writeFileSync(marked, zipSync(files));
    expect(await run([marked, "--offline", "--map", mapFile])).toMatchObject(expected);
  });

  // A date typed as zone-less text (t="d") is read in the machine's zone unless the read runs in UTC. 00:30 on
  // 5 January in Jerusalem is 4 January in UTC, which would put the session a day before its sets.
  test("a date typed as text gives the same date in every time zone", async () => {
    const files = unzipSync(readFileSync(book));
    const sessionsXml = strFromU8(files["xl/worksheets/sheet1.xml"]!);
    const typed = sessionsXml.replace(/<c r="(\w+)" s="\d+"><v>46027\.5<\/v><\/c>/, '<c r="$1" t="d"><v>2026-01-05T00:30:00</v></c>');
    expect(typed).not.toBe(sessionsXml);
    files["xl/worksheets/sheet1.xml"] = strToU8(typed);
    const marked = join(dir, "typed-date.xlsx");
    writeFileSync(marked, zipSync(files));
    const zone = process.env.TZ;
    try {
      for (const tz of ["Asia/Jerusalem", "America/Los_Angeles", "UTC"]) {
        process.env.TZ = tz;
        expect(await run([marked, "--offline", "--map", mapFile])).toMatchObject({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE) });
        expect(process.env.TZ).toBe(tz);
      }
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  test.each([
    [
      "a hyphenated namespace prefix on workbookPr",
      "xl/workbook.xml",
      (xml: string) => xml.replace("<workbookPr/>", '<ns-x:workbookPr xmlns:ns-x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" date1904="true"/>'),
    ],
    [
      "a cell typed as 30 February",
      "xl/worksheets/sheet1.xml",
      (xml: string) => xml.replace(/<c r="(\w+)" s="\d+"><v>46027\.5<\/v><\/c>/, '<c r="$1" t="d"><v>2026-02-30T00:30:00Z</v></c>'),
    ],
    [
      "a cell typed as 30 February with its digits written as character references",
      "xl/worksheets/sheet1.xml",
      (xml: string) => xml.replace(/<c r="(\w+)" s="\d+"><v>46027\.5<\/v><\/c>/, '<c r="$1" t="d"><v>2026-02-&#51;0T00:30:00Z</v></c>'),
    ],
    [
      "a cell typed as 30 February after its formula",
      "xl/worksheets/sheet2.xml",
      (xml: string) => xml.replace(/<c r="(\w+)" s="\d+"><v>46027\.5<\/v><\/c>/, '<c r="$1" t="d"><f>DATE(2026,2,30)</f><v>2026-02-30T00:30:00Z</v></c>'),
    ],
  ])("refuses a workbook with %s", async (_label, part, edit) => {
    const files = unzipSync(readFileSync(book));
    const xml = strFromU8(files[part]!);
    expect(edit(xml)).not.toBe(xml);
    files[part] = strToU8(edit(xml));
    const marked = join(dir, `refused-${++reports}.xlsx`);
    writeFileSync(marked, zipSync(files));
    expect(await run([marked, "--offline", "--map", mapFile])).toMatchObject({ code: 2, out: [], err: [expect.stringMatching(/^Refusing to read the input file: /)] });
  });

  test("map names are trimmed like the sheet's, and two names that trim to one are refused", async () => {
    const spaced = join(dir, "map-spaced.json");
    writeFileSync(spaced, JSON.stringify({ [`  ${PRESS} `]: "synthetic-press", [CURL]: { id: "synthetic-curl" } }));
    expect(await run([book, "--offline", "--map", spaced])).toMatchObject({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE) });
    // JSON.parse would keep only the second entry of a repeated name.
    const repeated = join(dir, "map-repeated.json");
    writeFileSync(repeated, `{"${CURL}": {"id": "synthetic-curl", "dumbbell": true}, "${PRESS}": "synthetic-press", "${CURL}": "synthetic-other"}`);
    expect(await run([book, "--offline", "--map", repeated])).toMatchObject({ code: 2, out: [] });
    const nested = join(dir, "map-nested.json");
    writeFileSync(nested, `{"${CURL}": {"id": "synthetic-curl", "dumbbell": true}, "${PRESS}": {"id": "synthetic-press", "dumbbell": false}}`);
    expect(await run([book, "--offline", "--map", nested])).toMatchObject({ code: 0 });
    const twoFields = join(dir, "map-two-fields.json");
    writeFileSync(twoFields, `{"${CURL}": {"id": "synthetic-curl", "dumbbell": true, "dumbbell": false}, "${PRESS}": "synthetic-press"}`);
    expect(await run([book, "--offline", "--map", twoFields])).toMatchObject({ code: 2, out: [] });
    const clash = join(dir, "map-clash.json");
    writeFileSync(clash, JSON.stringify({ [PRESS]: "synthetic-press", [` ${PRESS}`]: "synthetic-other" }));
    expect(await run([book, "--offline", "--map", clash])).toMatchObject({ code: 2, out: [] });
  });

  test("a workbook with no Sets sheet has that one validation error", async () => {
    const report = freshReport();
    expect(await run([sessionsOnly, "--offline", "--report", report])).toMatchObject({ code: 1, err: [] });
    expect(JSON.parse(readFileSync(report, "utf8")).errors).toEqual([{ sheet: "Sets", row: null, column: null, problem: "sheet missing", value: null }]);
  });

  test.each([
    ["in the repository", () => join(ROOT, "import-report.json")],
    ["in a repository folder", () => join(ROOT, "db", "import-report.json")],
    ["through a symlink into the repository", () => (symlinkSync(ROOT, join(dir, "repo-link")), join(dir, "repo-link", "import-report.json"))],
  ])("refuses a --report %s and writes nothing", async (_label, target) => {
    const report = target();
    expect(await run([book, "--offline", "--report", report])).toMatchObject({ code: 2, out: [], err: [expect.stringContaining("inside the repository")] });
    expect(existsSync(report)).toBe(false);
  });

  test("refuses a workbook with one stray cell far outside the data, before the reader builds its grid", async () => {
    const files = unzipSync(readFileSync(book));
    const sets = strFromU8(files["xl/worksheets/sheet2.xml"]!);
    const stray = sets.replace("</sheetData>", '<row r="1048576"><c r="XFD1048576" t="inlineStr"><is><t>x</t></is></c></row></sheetData>');
    expect(stray).not.toBe(sets);
    files["xl/worksheets/sheet2.xml"] = strToU8(stray);
    const marked = join(dir, "stray-cell.xlsx");
    writeFileSync(marked, zipSync(files));
    expect(await run([marked, "--offline", "--map", mapFile])).toMatchObject({
      code: 2,
      err: ["Refusing to read the input file: a cell lies far outside the data. Clear stray cells and save it again."],
    });
  });

  test.each([
    ["a Progress sheet", "xl/worksheets/sheet3.xml"],
    ["an embedded image", "xl/media/image1.png"],
    ["a chart sheet the workbook names", "xl/chartsheets/sheet1.xml"],
  ])("%s whose compressed data is corrupt changes nothing, since it is never unpacked", async (_label, entry) => {
    const files = unzipSync(readFileSync(book));
    files["xl/media/image1.png"] = new Uint8Array(4096).fill(7);
    files["xl/chartsheets/sheet1.xml"] = strToU8(`<chartsheet>${"<sheetPr/>".repeat(200)}</chartsheet>`);
    const rels = strFromU8(files["xl/_rels/workbook.xml.rels"]!);
    files["xl/_rels/workbook.xml.rels"] = strToU8(
      rels.replace(
        "</Relationships>",
        '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>',
      ),
    );
    expect(await run([withCorruptEntry(files, entry), "--offline", "--map", mapFile])).toMatchObject({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE) });
  });

  /** Relationship Type URIs, as Excel writes them. */
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  /** The fixture with its workbook relationships edited, written to a new file. */
  const withRels = (edit: (rels: string) => string, files = unzipSync(readFileSync(book))) => {
    const rels = strFromU8(files["xl/_rels/workbook.xml.rels"]!);
    expect(edit(rels)).not.toBe(rels);
    files["xl/_rels/workbook.xml.rels"] = strToU8(edit(rels));
    const path = join(dir, `rels-${++reports}.xlsx`);
    writeFileSync(path, zipSync(files));
    return path;
  };

  test("a relationship type written with a character reference still names shared strings moved to another path", async () => {
    const files = unzipSync(readFileSync(book));
    files["xl/text.xml"] = files["xl/sharedStrings.xml"]!;
    delete files["xl/sharedStrings.xml"];
    const marked = withRels(
      (rels) => rels.replace(/Type="[^"]*\/sharedStrings" Target="sharedStrings\.xml"/, `Type="${REL}/shared&#83;trings" Target="text.xml"`),
      files,
    );
    expect(await run([marked, "--offline", "--map", mapFile])).toMatchObject({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE) });
  });

  test("a relationship whose type only ends in sharedStrings is not taken for the shared strings", async () => {
    const marked = withRels((rels) =>
      rels.replace("<Relationship ", '<Relationship Id="rIdX" Type="http://example.invalid/extension/sharedStrings" Target="extension.xml"/><Relationship '),
    );
    expect(await run([marked, "--offline", "--map", mapFile])).toMatchObject({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE) });
  });

  test("styles moved to a new path are read from there, and a corrupt file left at the usual path changes nothing", async () => {
    const files = unzipSync(readFileSync(book));
    files["xl/styles-current.xml"] = files["xl/styles.xml"]!;
    const relinked = strFromU8(files["xl/_rels/workbook.xml.rels"]!).replace('Target="styles.xml"', 'Target="styles-current.xml"');
    expect(relinked).toContain("styles-current.xml");
    files["xl/_rels/workbook.xml.rels"] = strToU8(relinked);
    expect(await run([withCorruptEntry(files, "xl/styles.xml"), "--offline", "--map", mapFile])).toMatchObject({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE) });
  });

  test.each(["styles", "sharedStrings"])("%s at the usual path are still read when the workbook has lost its relationship to them", async (type) => {
    const files = unzipSync(readFileSync(book));
    const rels = strFromU8(files["xl/_rels/workbook.xml.rels"]!);
    const unlinked = rels.replace(new RegExp(`<Relationship [^>]*/${type}"[^>]*/>`), "");
    expect(unlinked).not.toBe(rels);
    files["xl/_rels/workbook.xml.rels"] = strToU8(unlinked);
    const marked = join(dir, `${type}-unlinked.xlsx`);
    writeFileSync(marked, zipSync(files));
    expect(await run([marked, "--offline", "--map", mapFile])).toMatchObject({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE) });
  });

  test("a relationship target written with a character reference still names its part", async () => {
    const files = unzipSync(readFileSync(book));
    const rels = strFromU8(files["xl/_rels/workbook.xml.rels"]!);
    const encoded = rels.replace('Target="sharedStrings.xml"', 'Target="shared&#83;trings.xml"');
    expect(encoded).not.toBe(rels);
    files["xl/_rels/workbook.xml.rels"] = strToU8(encoded);
    const marked = join(dir, "encoded-target.xlsx");
    writeFileSync(marked, zipSync(files));
    expect(await run([marked, "--offline", "--map", mapFile])).toMatchObject({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE) });
  });

  test("a formula error in Done sets blocks, rather than reading as a count of 0", async () => {
    const files = unzipSync(readFileSync(book));
    const sessionsXml = strFromU8(files["xl/worksheets/sheet1.xml"]!);
    // Row 10 is the second A session; Done sets is column D.
    const broken = sessionsXml.replace(/<c r="D10"[^>]*>.*?<\/c>/, '<c r="D10" t="e"><f>NA()</f><v>#N/A</v></c>');
    expect(broken).not.toBe(sessionsXml);
    files["xl/worksheets/sheet1.xml"] = strToU8(broken);
    const marked = join(dir, "done-sets-error.xlsx");
    writeFileSync(marked, zipSync(files));
    const report = freshReport();
    expect(await run([marked, "--offline", "--map", mapFile, "--report", report])).toMatchObject({ code: 1 });
    expect(JSON.parse(readFileSync(report, "utf8")).errors).toEqual([
      { sheet: "Sessions", row: 10, column: "Done sets", problem: "is a spreadsheet error", value: "#N/A" },
    ]);
  });

  test("a date that is not a real day in Progress changes nothing, since Progress is not read", async () => {
    const files = unzipSync(readFileSync(book));
    const progress = strFromU8(files["xl/worksheets/sheet3.xml"]!);
    const typed = progress.replace("</row>", '<c r="C1" t="d"><v>2026-02-30T00:30:00Z</v></c></row>');
    expect(typed).not.toBe(progress);
    files["xl/worksheets/sheet3.xml"] = strToU8(typed);
    const marked = join(dir, "progress-bad-date.xlsx");
    writeFileSync(marked, zipSync(files));
    expect(await run([marked, "--offline", "--map", mapFile])).toMatchObject({ code: 0, out: fixtureSummary(OFFLINE, OFFLINE) });
  });

  test("a report folder swapped for a link while the lookup runs is caught, and nothing is written through it", async () => {
    const folder = join(dir, "swap-folder");
    const elsewhere = join(dir, "swap-elsewhere");
    mkdirSync(folder);
    mkdirSync(elsewhere);
    const pg = await migratedPglite();
    const app = pgliteDb(pg, "bend_app");
    const swapping: Db = {
      query: app.query,
      readOnlySnapshot: async (queries) => {
        renameSync(folder, `${folder}-moved`);
        symlinkSync(elsewhere, folder);
        return app.readOnlySnapshot(queries);
      },
    };
    const result = await run([book, "--report", join(folder, "report.json"), "--map", mapFile], { db: swapping });
    await pg.close();
    expect(result).toMatchObject({ code: 2, err: ["Refusing to write the report: its folder changed after it was checked. Nothing was inserted."] });
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  test("refuses to overwrite an existing --report", async () => {
    const report = freshReport();
    writeFileSync(report, "earlier report");
    expect(await run([book, "--offline", "--report", report])).toMatchObject({ code: 2, out: [], err: [expect.stringContaining("already exists")] });
    expect(readFileSync(report, "utf8")).toBe("earlier report");
  });

  test.each([
    ["a repository file", () => join(ROOT, "package.json")],
    ["a symlink to a repository file", () => (symlinkSync(join(ROOT, "package.json"), join(dir, "linked.xlsx")), join(dir, "linked.xlsx"))],
  ])("refuses an input that is %s", async (_label, input) => {
    expect(await run([input(), "--offline"])).toMatchObject({ code: 2, out: [], err: [expect.stringContaining("inside the repository")] });
  });

  test.each([
    ["an array", "[]"],
    ["a number for an id", JSON.stringify({ [PRESS]: 5 })],
    ["an empty id", JSON.stringify({ [PRESS]: "" })],
    ["a number for an entry's id", JSON.stringify({ [PRESS]: { id: 5 } })],
    ["an unknown key", JSON.stringify({ [PRESS]: { id: "synthetic-press", barbell: true } })],
    ["a dumbbell that is not a boolean", JSON.stringify({ [PRESS]: { dumbbell: "yes" } })],
    ["text that is not JSON", `{ "${PRESS}": `],
  ])("refuses a --map with %s, naming no exercise", async (_label, content) => {
    const path = join(dir, `map-${++reports}.json`);
    writeFileSync(path, content);
    expect(await run([book, "--offline", "--map", path])).toMatchObject({ code: 2, out: [], err: [expect.stringContaining("--map")] });
  });

  test("a file with validation errors exits 1, and the report names each error's sheet, row and column", async () => {
    const report = freshReport();
    const result = await run([bad, "--offline", "--report", report]);
    expect(result).toMatchObject({ code: 1, err: [] });
    expect(result.out.at(-1)).toBe("validation errors: 6");
    expect(JSON.parse(readFileSync(report, "utf8")).errors.map((e: Record<string, unknown>) => [e.sheet, e.row, e.column, e.problem])).toEqual([
      ["Sessions", 3, "Session ID", "not a uuid"],
      ["Sessions", 3, "Date", "not a date"],
      ["Sets", 2, "Done", "not Yes or No"],
      ["Sets", 3, "Weight (kg)", "blank on a done set"],
      ["Sets", 4, "Weight (kg)", "not a number above 0"],
      ["Sets", 5, "Session ID", "not in Sessions"],
    ]);
  });
});

describe("as a real process, no failure names a file", () => {
  // Named as a real export might be, after a person and a date. FORBIDDEN catches it too.
  const PERSON = "Synthetic-Person-2026-01-05";
  let folder: string;
  let input: string;
  beforeAll(() => {
    folder = join(dir, PERSON);
    mkdirSync(folder);
    input = join(folder, `${PERSON}.xlsx`);
    copyFileSync(book, input);
  });
  const file = (name: string, content: string, mtime = NOW) => {
    const path = join(folder, name);
    writeFileSync(path, content);
    utimesSync(path, mtime, mtime);
    return path;
  };
  const lines = (text: string) => (text.trim() ? text.trimEnd().split("\n") : []);

  const DB_URL = { BEND_IMPORT_DATABASE_URL: ENV.BEND_IMPORT_DATABASE_URL };
  test.each<[string, () => string[], Record<string, string>, string]>([
    ["a missing input", () => [join(folder, `${PERSON}-missing.xlsx`), "--offline"], {}, "Cannot find the input file."],
    [
      "an input in the repository",
      () => (symlinkSync(join(ROOT, "package.json"), join(folder, `${PERSON}-linked.xlsx`)), [join(folder, `${PERSON}-linked.xlsx`), "--offline"]),
      {},
      "Refusing to read the input file: it is inside the repository. Keep the spreadsheet outside it.",
    ],
    ["an input that is not a workbook", () => [file(`${PERSON}-text.xlsx`, "not a workbook"), "--offline"], {}, "Cannot read the input file as an .xlsx workbook."],
    [
      "a report in the repository",
      () => [input, "--offline", "--report", join(ROOT, `${PERSON}.json`)],
      {},
      "Refusing to write the report: it is inside the repository. Write reports outside it.",
    ],
    [
      "a report in a folder that does not exist",
      () => [input, "--offline", "--report", join(folder, "missing", `${PERSON}.json`)],
      {},
      "The folder for the report does not exist.",
    ],
    [
      "a report that exists",
      () => [input, "--offline", "--report", file(`${PERSON}-report.json`, "earlier report")],
      {},
      "Refusing to overwrite the report: it already exists.",
    ],
    [
      "a report that cannot be created",
      () => [input, "--offline", "--report", join(folder, `${PERSON}-${"x".repeat(300)}.json`)],
      {},
      "Could not write the report (ENAMETOOLONG). Nothing was inserted.",
    ],
    [
      "a missing backup",
      () => [input, "--apply", "--backup", join(folder, `${PERSON}-backup.json`)],
      DB_URL,
      "Refusing to apply: the backup is not a file. Run bun scripts/backup.ts --out <file> first.",
    ],
    [
      "a stale backup",
      () => [input, "--apply", "--backup", file(`${PERSON}-stale.json`, JSON.stringify(realBackup), new Date(NOW.getTime() - 2 * 3_600_000))],
      DB_URL,
      "Refusing to apply: the backup was not written in the last 60 minutes. Take a new one.",
    ],
    [
      "a backup that is not one",
      () => [input, "--apply", "--backup", file(`${PERSON}-bad.json`, "not json")],
      DB_URL,
      "Refusing to apply: the backup is not one written by bun scripts/backup.ts.",
    ],
  ])("%s", (_label, args, env, message) => {
    const proc = Bun.spawnSync({ cmd: [process.execPath, "scripts/import-xlsx.ts", ...args()], cwd: ROOT, env: { PATH: process.env.PATH ?? "", ...env } });
    const [out, err] = [lines(proc.stdout.toString()), lines(proc.stderr.toString())];
    expectNoLeak(out, err);
    expect([...out, ...err].join("\n")).not.toContain(PERSON);
    expect({ code: proc.exitCode, err }).toEqual({ code: 2, err: [message] });
  });
});

describe("--apply", () => {
  /** A fresh database with the fixture already applied, so each test stands on its own. */
  const applied = async (): Promise<PGlite> => {
    const pg = await migratedPglite();
    expect((await run([book, "--apply", "--backup", goodBackup(), "--map", mapFile], { db: pgliteDb(pg, "bend_app") })).code).toBe(0);
    return pg;
  };

  test("inserts every session and set as bend_app, stored as the sheet has them", async () => {
    const pg = await migratedPglite();
    expect(await run([book, "--apply", "--backup", goodBackup(), "--map", mapFile], { db: pgliteDb(pg, "bend_app") })).toEqual({
      code: 0,
      out: [...fixtureSummary(5, 0), "inserted: 5", "skipped (already present): 0"],
      err: [HINT],
      connected: 1,
    });
    // In date order, so seq keeps it, though the sheet has row 8 (2026-01-12) above row 9 (2026-01-09).
    const sessions = await pg.query<Record<string, unknown>>(
      "select source, source_ref, date::text, label, letter, recovery, note, client_key, tags from sessions order by seq",
    );
    expect(sessions.rows.map((r) => Object.values(r))).toEqual([
      ["import_xlsx", REF[0], "2026-01-05", "A", "A", "Synthetic recovery good", null, null, []],
      ["import_xlsx", REF[1], "2026-01-07", "B", "B", null, "Synthetic note two", null, []],
      ["import_xlsx", REF[2], "2026-01-09", "C", "C", null, null, null, []],
      ["import_xlsx", REF[3], "2026-01-12", "Intro", null, null, null, null, []],
      ["import_xlsx", REF[4], "2026-01-14", "A", "A", null, null, null, []],
    ]);
    const sets = await pg.query<Record<string, unknown>>(
      `select s.source_ref, x.exercise_order, x.exercise_id, x.exercise_name, x.set_no, x.weight::float8 as weight, x.weight_basis, x.reps, x.rir, x.done
       from session_sets x join sessions s on s.id = x.session_id order by s.seq, x.exercise_order, x.set_no`,
    );
    expect(sets.rows.map((r) => Object.values(r))).toEqual([
      [REF[0], 1, "synthetic-press", PRESS, 1, 55, null, 8, null, true],
      [REF[0], 1, "synthetic-press", PRESS, 2, 55, null, 8, null, true],
      [REF[0], 2, "synthetic-curl", CURL, 1, 24, "combined", 10, null, true],
      [REF[0], 2, "synthetic-curl", CURL, 2, 24, "combined", 10, null, true],
      [REF[1], 1, null, ROW, 1, 12.5, null, 12, null, true],
      [REF[1], 1, null, ROW, 2, 12.5, null, 12, null, true],
      [REF[1], 1, null, ROW, 3, null, null, null, null, false],
      [REF[1], 2, "synthetic-curl", CURL, 1, 24, "combined", 10, null, true],
      [REF[2], 1, "synthetic-curl", CURL, 1, 26, "combined", 8, null, true],
      [REF[2], 1, "synthetic-curl", CURL, 2, 26, "combined", 8, null, true],
      [REF[2], 2, "synthetic-press", PRESS, 1, 57.5, null, 6, null, true],
      [REF[3], 1, "synthetic-press", PRESS, 1, 45, null, 10, null, true],
      [REF[3], 1, "synthetic-press", PRESS, 2, null, null, null, null, false],
      [REF[4], 1, "synthetic-curl", CURL, 1, 12, null, 10, null, true],
      [REF[4], 1, "synthetic-curl", CURL, 2, 12, null, 9, null, true],
      [REF[4], 1, "synthetic-curl", CURL, 3, 12, "combined", null, null, false],
    ]);
    await pg.close();
  });

  test("a second apply inserts nothing, and a dry run then has nothing to insert", async () => {
    const pg = await applied();
    const db = pgliteDb(pg, "bend_app");
    expect((await run([book, "--apply", "--backup", goodBackup(), "--map", mapFile], { db })).out).toEqual([
      ...fixtureSummary(0, 5),
      "inserted: 0",
      "skipped (already present): 5",
    ]);
    expect((await run([book, "--map", mapFile], { db })).out).toEqual(fixtureSummary(0, 5));
    expect(await counts(pg)).toEqual({ sessions: 5, sets: 16 });
    await pg.close();
  });

  test("a session stored after the lookup, as by a concurrent run, is skipped rather than stored twice", async () => {
    const pg = await applied();
    const app = pgliteDb(pg, "bend_app");
    const blind: Db = { query: app.query, readOnlySnapshot: async (queries) => queries.map(() => []) };
    expect((await run([book, "--apply", "--backup", goodBackup(), "--map", mapFile], { db: blind })).out).toEqual([
      ...fixtureSummary(5, 0),
      "inserted: 0",
      "skipped (already present): 5",
    ]);
    expect(await counts(pg)).toEqual({ sessions: 5, sets: 16 });
    await pg.close();
  });

  test("the imported sessions are sealed: no later set, update or delete", async () => {
    const pg = await applied();
    const insertSet = `insert into session_sets (session_id, exercise_order, exercise_name, set_no, weight, reps, done)
      select id, 9, 'Synthetic press', 1, 50, 5, true from sessions where source_ref = $1`;
    await expect(pgliteDb(pg, "bend_app").query(insertSet, [REF[3]])).rejects.toThrow(/is already stored; its sets must be inserted with it/);
    await expect(pg.query("update sessions set note = 'changed' where source = 'import_xlsx'")).rejects.toThrow(/append-only: UPDATE on sessions/);
    await expect(pg.query("update session_sets set reps = 1")).rejects.toThrow(/append-only: UPDATE on session_sets/);
    await expect(pg.query("delete from session_sets")).rejects.toThrow(/append-only: DELETE on session_sets/);
    await expect(pg.query("delete from sessions where source = 'import_xlsx'")).rejects.toThrow(/append-only: DELETE on sessions/);
    await expect(pgliteDb(pg, "bend_app").query("delete from sessions")).rejects.toThrow(/permission denied/);
    expect(await counts(pg)).toEqual({ sessions: 5, sets: 16 });
    await pg.close();
  });

  const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
  test.each<[string, () => string, number]>([
    ["written and exported now", () => goodBackup(), 61],
    ["exported 30 minutes before it was written", () => backupWith({ exportedAt: minutes(-30).toISOString() }), 31],
    ["written 30 minutes before now, exported now", () => goodBackup(minutes(-30)), 31],
  ])("a backup %s that turns 60 minutes old during the run stops it before the next session", async (_label, backupPath, after) => {
    const pg = await migratedPglite();
    const app = pgliteDb(pg, "bend_app");
    let clock = NOW;
    // Each insert takes the clock past the backup's 60 minutes, so only the first session may go in.
    const slow: Db = {
      readOnlySnapshot: (queries) => app.readOnlySnapshot(queries),
      query: async (text, params = []) => {
        const rows = await app.query(text, params);
        clock = minutes(after);
        return rows;
      },
    };
    const result = await run([book, "--apply", "--backup", backupPath(), "--map", mapFile], { db: slow, now: () => clock });
    expect(result).toMatchObject({ code: 1, out: [...fixtureSummary(5, 0), "inserted: 1", "skipped (already present): 0"] });
    expect(result.err.at(-1)).toBe("Stopped at Sessions row 6: the backup is now more than 60 minutes old. Take a new one and rerun.");
    expect(await counts(pg)).toEqual({ sessions: 1, sets: 4 });
    await pg.close();
  });
});

describe("--apply refuses and inserts nothing", () => {
  let pg: PGlite;
  beforeAll(async () => {
    pg = await migratedPglite();
  });
  afterAll(async () => {
    expect(await counts(pg)).toEqual({ sessions: 0, sets: 0 });
    await pg.close();
  });

  const HOUR = 3_600_000;
  test.each<[string, () => string[], string]>([
    ["with no --backup", () => [book, "--apply"], "--backup"],
    ["with --offline", () => [book, "--apply", "--offline", "--backup", goodBackup()], "--offline"],
    ["when the backup is missing", () => [book, "--apply", "--backup", join(dir, "no-backup.json")], "not a file"],
    ["when the backup file is over 60 minutes old", () => [book, "--apply", "--backup", goodBackup(new Date(NOW.getTime() - HOUR - 60_000))], "60 minutes"],
    ["when the backup file is over 5 minutes in the future", () => [book, "--apply", "--backup", goodBackup(new Date(NOW.getTime() + 6 * 60_000))], "60 minutes"],
    [
      "when the backup was exported over 60 minutes ago, though its file is new",
      () => [book, "--apply", "--backup", backupWith({ exportedAt: new Date(NOW.getTime() - HOUR - 60_000).toISOString() })],
      "60 minutes",
    ],
    [
      "when the backup was exported over 5 minutes in the future",
      () => [book, "--apply", "--backup", backupWith({ exportedAt: new Date(NOW.getTime() + 6 * 60_000).toISOString() })],
      "60 minutes",
    ],
    ["when the backup's exportedAt is not a date", () => [book, "--apply", "--backup", backupWith({ exportedAt: "yesterday" })], "60 minutes"],
    ["when the backup has no exportedAt", () => [book, "--apply", "--backup", backupWith({ exportedAt: undefined })], "not one written"],
    ["when the backup is not bend's", () => [book, "--apply", "--backup", backupWith({ app: "other" })], "not one written"],
    ["when the backup has another schemaVersion", () => [book, "--apply", "--backup", backupWith({ schemaVersion: 2 })], "not one written"],
    ["when the backup has no tables", () => [book, "--apply", "--backup", backupWith({ tables: undefined })], "not one written"],
    [
      "when the backup is missing a table",
      () => [book, "--apply", "--backup", backupWith({ tables: { ...realBackup.tables, audit_log: undefined } })],
      "not one written",
    ],
    ["when a backup table is not a list", () => [book, "--apply", "--backup", backupWith({ tables: { ...realBackup.tables, sessions: {} } })], "not one written"],
    ["when the backup is not JSON", () => [book, "--apply", "--backup", backupFile("not json")], "not one written"],
    ["when the backup has no app session list", () => [book, "--apply", "--backup", backupWith({ sessions: undefined })], "not one written"],
    [
      "when the backup is a link to a .partial- file that backup.ts never finished",
      () => {
        const partial = join(dir, `linked.json.partial-89abcdef`);
        writeFileSync(partial, JSON.stringify(realBackup));
        const link = join(dir, `latest-backup-${++reports}.json`);
        symlinkSync(partial, link);
        return [book, "--apply", "--backup", link];
      },
      "never finished",
    ],
    [
      "when the backup is a .partial- file that backup.ts never finished",
      () => {
        const partial = join(dir, `unfinished.json.partial-0123abcd`);
        writeFileSync(partial, JSON.stringify(realBackup));
        return [book, "--apply", "--backup", partial];
      },
      "never finished",
    ],
  ])("%s, before connecting", async (_label, args, reason) => {
    expect(await run(args(), { db: pgliteDb(pg, "bend_app") })).toMatchObject({ code: 2, out: [], err: [expect.stringContaining(reason)], connected: 0 });
  });

  test("when the file has validation errors", async () => {
    const result = await run([bad, "--apply", "--backup", goodBackup()], { db: pgliteDb(pg, "bend_app") });
    expect(result).toMatchObject({ code: 2, err: [HINT, "Refusing to apply: the file has 6 validation errors. Nothing was inserted."] });
    expect(result.out.at(-1)).toBe("validation errors: 6");
  });

  // Stored, the session would be sealed with no sets, and a corrected rerun would skip it.
  test("when a session declares done sets but Sets has none for it", async () => {
    const result = await run([setless, "--apply", "--backup", goodBackup()], { db: pgliteDb(pg, "bend_app") });
    expect(result).toMatchObject({ code: 2, err: [HINT, "Refusing to apply: the file has 1 validation errors. Nothing was inserted."] });
    expect(await counts(pg)).toEqual({ sessions: 0, sets: 0 });
  });
});

test("a database error stops the run at that session without its message, stores none of it, and a rerun converges", async () => {
  const pg = await migratedPglite();
  const app = pgliteDb(pg, "bend_app");
  // The database refuses the third session in insert order (sheet row 9): its first set becomes done with no weight.
  const failing: Db = {
    readOnlySnapshot: (queries) => app.readOnlySnapshot(queries),
    query: (text, params = []) => {
      if (params[0] !== REF[2]) return app.query(text, params);
      const sets = JSON.parse(String(params[6])) as Record<string, unknown>[];
      return app.query(text, [...params.slice(0, 6), JSON.stringify(sets.map((s, i) => (i === 0 ? { ...s, weight: null } : s)))]);
    },
  };
  const args = [book, "--apply", "--backup", goodBackup(), "--map", mapFile];
  const first = await run(args, { db: failing });
  expect(first).toMatchObject({ code: 1, out: [...fixtureSummary(5, 0), "inserted: 2", "skipped (already present): 0"] });
  expect(first.err.at(-1)).toBe(
    "Stopped at Sessions row 9: the database refused it (SQLSTATE 23514, constraint session_sets_check). Nothing from that session was stored. Rerun to continue.",
  );
  expect((await pg.query("select source_ref from sessions order by seq")).rows).toEqual([{ source_ref: REF[0] }, { source_ref: REF[1] }]);
  expect(await counts(pg)).toEqual({ sessions: 2, sets: 8 });

  expect((await run(args, { db: app })).out).toEqual([...fixtureSummary(3, 2), "inserted: 3", "skipped (already present): 2"]);
  expect(await counts(pg)).toEqual({ sessions: 5, sets: 16 });
  await pg.close();
});

test("Notes are stored as written, outer spaces and line breaks included, and a Recovery of only spaces is NULL", async () => {
  const pg = await migratedPglite();
  expect(await run([spaced, "--apply", "--backup", goodBackup(), "--map", mapFile], { db: pgliteDb(pg, "bend_app") })).toMatchObject({ code: 0 });
  expect((await pg.query("select recovery, note from sessions")).rows).toEqual([{ recovery: null, note: SPACED_NOTE }]);
  await pg.close();
});

test.each([
  ["with no code", new Error("Synthetic network failure"), "no SQLSTATE"],
  ["with a socket error code", Object.assign(new Error("Synthetic network failure"), { code: "ECONNRESET" }), "no SQLSTATE"],
  ["with a five-letter socket error code", Object.assign(new Error("Synthetic network failure"), { code: "EPIPE" }), "no SQLSTATE"],
  ["with SQLSTATE 08007, transaction resolution unknown", Object.assign(new Error("Synthetic"), { severity: "ERROR", code: "08007" }), "SQLSTATE 08007"],
  ["with SQLSTATE 40003, statement completion unknown", Object.assign(new Error("Synthetic"), { severity: "ERROR", code: "40003" }), "SQLSTATE 40003"],
])("a reply lost after the commit (%s) stops the run without saying the session was not stored, and a rerun skips it", async (_label, lost, diagnostic) => {
  const pg = await migratedPglite();
  const app = pgliteDb(pg, "bend_app");
  // The third session in insert order (sheet row 9) is stored, then its reply is lost on the way back.
  const lossy: Db = {
    readOnlySnapshot: (queries) => app.readOnlySnapshot(queries),
    query: async (text, params = []) => {
      const rows = await app.query(text, params);
      if (params[0] === REF[2]) throw lost;
      return rows;
    },
  };
  const args = [book, "--apply", "--backup", goodBackup(), "--map", mapFile];
  const first = await run(args, { db: lossy });
  expect(first).toMatchObject({ code: 1, out: [...fixtureSummary(5, 0), "inserted: 2", "skipped (already present): 0"] });
  expect(first.err.at(-1)).toBe(
    `Stopped at Sessions row 9: no answer from the database (${diagnostic}), so whether that session was stored is unknown. A rerun skips it if it was. Rerun to continue.`,
  );
  expect(await counts(pg)).toEqual({ sessions: 3, sets: 11 });

  expect((await run(args, { db: app })).out).toEqual([...fixtureSummary(2, 3), "inserted: 2", "skipped (already present): 3"]);
  expect(await counts(pg)).toEqual({ sessions: 5, sets: 16 });
  await pg.close();
});
