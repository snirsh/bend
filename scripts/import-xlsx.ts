// Imports the gym-progress spreadsheet as spreadsheet history: sessions with source 'import_xlsx' and their sets.
// It only inserts, a rerun adds nothing, and it changes nothing unless given --apply.
// Usage: bun scripts/import-xlsx.ts <file.xlsx> [--dry-run | --apply --backup <file>] [--map <json>] [--report <path>] [--offline]
// (connects to BEND_IMPORT_DATABASE_URL)
import { lstat, open, readFile, realpath, stat } from "node:fs/promises";
import { parseArgs as parseFlags } from "node:util";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { readSheet, SheetNotFoundError, type CellValue } from "read-excel-file/node";
import { neonDb, type Db } from "../server/db.ts";
import { MAX_INTEGER, unstorableText } from "../server/sync.ts";
import { isPartialBackup, TABLES } from "./backup.ts";
import { insideRepo, newFilePath, UNCHECKED } from "./repo-path.ts";

/**
 * A done dumbbell set may have been logged per hand (half the combined weight) when its weight is at most this share
 * of the median done weight of its exercise across the file.
 */
const PER_HAND_MEDIAN_SHARE = 0.6;
/**
 * The same suspicion between two consecutive sessions of an exercise whose top done weights differ by this factor
 * or more, either way, about the factor of 2 between per hand and combined. The lower session is the suspect.
 */
const PER_HAND_JUMP_RATIO = 1.8;
/** Slack for both comparisons above, so a weight or ratio exactly on the line counts though floating point lands a hair off. */
const EPS = 1e-9;
/** --apply needs a backup written at most this long before now, or at most BACKUP_MAX_AHEAD_MS after it (clock skew). */
const BACKUP_MAX_AGE_MS = 60 * 60_000;
const BACKUP_MAX_AHEAD_MS = 5 * 60_000;

/** A cell whose formula gave an error (#N/A, #DIV/0!). The reader gives such a cell as empty, so it is marked here. */
export class SheetError {
  constructor(readonly code: string) {}
}
export type Cell = CellValue | SheetError | null;
/** Each sheet's rows as read: index i is spreadsheet row i + 1, blank rows included. */
export type Workbook = Readonly<Record<string, readonly (readonly Cell[])[]>>;
/** Exercise name as written in the sheet, to its catalog id and whether it is a dumbbell exercise. */
export type ExerciseMap = ReadonlyMap<string, { readonly id: string | null; readonly dumbbell: boolean | null }>;

/** Each sheet's columns, found by these header labels. Progress and any other sheet are ignored. */
const COLUMNS = {
  Sessions: { date: "Date", workout: "Workout", doneSets: "Done sets", totalReps: "Total reps", recovery: "Recovery", notes: "Notes", ref: "Session ID" },
  Sets: { date: "Date", workout: "Workout", exercise: "Exercise", set: "Set", weight: "Weight (kg)", reps: "Reps", done: "Done", ref: "Session ID" },
} as const;
type SheetName = keyof typeof COLUMNS;
type Line<S extends SheetName> = { readonly row: number; readonly cells: Readonly<Record<keyof (typeof COLUMNS)[S], Cell>> };

export type Letter = "A" | "B" | "C";
export type ImportSet = {
  readonly row: number;
  readonly exerciseName: string;
  readonly exerciseId: string | null;
  readonly exerciseOrder: number;
  readonly setNo: number;
  readonly weight: number | null;
  readonly reps: number | null;
  readonly done: boolean;
  readonly weightBasis: "combined" | null;
};
export type ImportSession = {
  readonly ref: string;
  readonly row: number;
  readonly date: string;
  readonly label: string;
  readonly letter: Letter | null;
  readonly recovery: string | null;
  readonly note: string | null;
  readonly sets: readonly ImportSet[];
};

export type Problem =
  | "sheet missing"
  | "header row missing"
  | "header label repeated"
  | "more than the done rows in Sets"
  | "empty"
  | "not a date"
  | "not a uuid"
  | "duplicate"
  | "not in Sessions"
  | "differs from its session"
  | "not a whole number from 1"
  | "not Yes or No"
  | "not a number above 0"
  | "not a whole number from 0 to 2147483647"
  | "blank on a done set"
  | "has a character the database cannot store"
  | "is a spreadsheet error";
/**
 * A row that blocks --apply. `row` and `column` are null when the whole sheet or its header is missing. A repeated
 * header label has the header's row and the label as its column.
 */
export type Issue = { readonly sheet: SheetName; readonly row: number | null; readonly column: string | null; readonly problem: Problem; readonly value: Cell };
export type Flag =
  | { readonly kind: "non_rotation_label"; readonly sheet: "Sessions"; readonly row: number; readonly ref: string; readonly label: string }
  | {
      readonly kind: "possible_per_hand";
      readonly sheet: "Sets";
      readonly row: number;
      readonly ref: string;
      readonly exercise: string;
      readonly weight: number;
      /** median: against the exercise's median done weight. jump: against the top weight of the session next to it. */
      readonly rule: "median" | "jump";
      readonly against: number;
    }
  | {
      /** A set marked not done that still has a weight or reps. They are stored as written, never cleared. */
      readonly kind: "not_done_with_values";
      readonly sheet: "Sets";
      readonly row: number;
      readonly ref: string;
      readonly exercise: string;
      readonly weight: number | null;
      readonly reps: number | null;
    }
  | {
      readonly kind: "derived_total_mismatch";
      readonly sheet: "Sessions";
      readonly row: number;
      readonly ref: string;
      readonly doneSets: Cell;
      readonly derivedDoneSets: number;
      readonly totalReps: Cell;
      readonly derivedTotalReps: number;
    };
export type Plan = {
  /** Insert order: by date, then sheet row, so seq keeps same-date order. Rows with errors are left out. */
  readonly sessions: readonly ImportSession[];
  readonly errors: readonly Issue[];
  readonly flags: readonly Flag[];
  readonly unmappedNames: readonly string[];
  /** Non-blank data rows in each sheet. */
  readonly rows: Readonly<Record<SheetName, number>>;
};

// ---- Pure core ----

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DUMBBELL = /\b(?:db|dumbbells?)\b/i;
const DONE = new Map([
  ["yes", true],
  ["no", false],
]);
const isLetter = (label: string): label is Letter => label === "A" || label === "B" || label === "C";

/** A cell as text. A date cell is its UTC calendar date, so the text does not depend on the machine's time zone. */
const str = (cell: CellValue | SheetError): string =>
  cell instanceof SheetError ? cell.code : cell instanceof Date && !Number.isNaN(cell.getTime()) ? cell.toISOString().slice(0, 10) : String(cell);
const text = (cell: Cell): string => (cell === null ? "" : str(cell).trim());
const blank = (cell: Cell): boolean => text(cell) === "";
/** A Session ID in lower case, so one that differs only in case is the same session. */
const refOf = (cell: Cell): string => text(cell).toLowerCase();
/**
 * The earliest date read as a workout date. A cell holding only a time (7:30) or a duration reads as 30 December 1899
 * or a few days after it, so anything this early is a time, not a date.
 */
const EARLIEST_DATE = "1990-01-01";
/** The UTC calendar date of a date cell, or null for anything else, a time-only cell included. */
const dateOf = (cell: Cell): string | null => {
  if (!(cell instanceof Date) || Number.isNaN(cell.getTime())) return null;
  const iso = cell.toISOString().slice(0, 10);
  return /^\d{4}-\d\d-\d\d$/.test(iso) && iso >= EARLIEST_DATE ? iso : null;
};
const whole = (cell: Cell, min: number): number | null => (typeof cell === "number" && Number.isInteger(cell) && cell >= min && cell <= MAX_INTEGER ? cell : null);
const positive = (cell: Cell): number | null => (typeof cell === "number" && Number.isFinite(cell) && cell > 0 ? cell : null);
const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** The sheet's data rows below its header, skipping rows blank in every column it reads. */
const linesOf = <S extends SheetName>(workbook: Workbook, sheet: S, errors: Issue[]): Line<S>[] => {
  const data = workbook[sheet];
  const spec: Readonly<Record<string, string>> = COLUMNS[sheet];
  const labels = Object.values(spec);
  const headerAt = data?.findIndex((r) => labels.every((label) => r.some((c) => text(c) === label))) ?? -1;
  if (!data || headerAt < 0) {
    errors.push({ sheet, row: null, column: null, problem: data ? "header row missing" : "sheet missing", value: null });
    return [];
  }
  const header = data[headerAt]!.map(text);
  // Two columns under one label: either could be the data, so the sheet is not read.
  const repeated = labels.filter((label) => header.indexOf(label) !== header.lastIndexOf(label));
  for (const label of repeated) errors.push({ sheet, row: headerAt + 1, column: label, problem: "header label repeated", value: label });
  if (repeated.length > 0) return [];
  const columns = Object.entries(spec).map(([key, label]) => [key, header.indexOf(label)] as const);
  return data.flatMap((r, i) => {
    if (i <= headerAt) return [];
    // An error result blocks wherever it is read, since read as empty it could pass for a count of 0 or a blank note.
    for (const [key, j] of columns) {
      const cell = r[j];
      if (cell instanceof SheetError) errors.push({ sheet, row: i + 1, column: spec[key]!, problem: "is a spreadsheet error", value: cell.code });
    }
    // Reported once above, an error cell then reads as empty, so the later checks do not report it again as a bad value.
    const cells = Object.fromEntries(columns.map(([key, j]) => [key, r[j] instanceof SheetError ? null : (r[j] ?? null)])) as Line<S>["cells"];
    return Object.values<Cell>(cells).every(blank) ? [] : [{ row: i + 1, cells }];
  });
};

/** Records a problem with one cell of `line`. */
const reporter =
  <S extends SheetName>(errors: Issue[], sheet: S, line: Line<S>) =>
  (key: keyof (typeof COLUMNS)[S], problem: Problem): void => {
    errors.push({ sheet, row: line.row, column: COLUMNS[sheet][key] as string, problem, value: line.cells[key] });
  };

type Head = Omit<ImportSession, "sets"> & { readonly doneSets: Cell; readonly totalReps: Cell };
type Draft = { readonly ref: string; readonly dumbbell: boolean; readonly set: Omit<ImportSet, "weightBasis"> };
type Suspect = { readonly weight: number; readonly rule: "median" | "jump"; readonly against: number };

/** The done dumbbell sets that look logged per hand. `sessions` are in date order. A set is caught by one rule only. */
const perHand = (sessions: readonly (readonly Draft[])[]): Map<Draft, Suspect> => {
  type Done = { readonly draft: Draft; readonly weight: number };
  const visits = new Map<string, Done[][]>(); // per exercise, the done sets of each session that has some
  for (const drafts of sessions) {
    const here = new Map<string, Done[]>();
    for (const draft of drafts) {
      const { exerciseId, exerciseName, done, weight } = draft.set;
      if (!draft.dumbbell || !done || weight === null) continue;
      // Catalog ids and names as written are separate key spaces: a name that happens to equal some id is another exercise.
      const key = exerciseId === null ? `name:${exerciseName}` : `id:${exerciseId}`;
      here.set(key, [...(here.get(key) ?? []), { draft, weight }]);
    }
    for (const [key, done] of here) visits.set(key, [...(visits.get(key) ?? []), done]);
  }
  const found = new Map<Draft, Suspect>();
  for (const exercise of visits.values()) {
    const middle = median(exercise.flat().map((d) => d.weight));
    for (const { draft, weight } of exercise.flat()) {
      if (weight <= PER_HAND_MEDIAN_SHARE * middle + EPS) found.set(draft, { weight, rule: "median", against: middle });
    }
    const tops = exercise.map((done) => Math.max(...done.map((d) => d.weight)));
    for (let i = 1; i < exercise.length; i++) {
      const [before, after] = [tops[i - 1]!, tops[i]!];
      if (Math.max(before, after) / Math.min(before, after) < PER_HAND_JUMP_RATIO - EPS) continue;
      const [low, high] = before < after ? [i - 1, after] : [i, before];
      for (const { draft, weight } of exercise[low]!) if (!found.has(draft)) found.set(draft, { weight, rule: "jump", against: high });
    }
  }
  return found;
};

/** What importing `workbook` would insert, what blocks it, and what looks wrong. Reads nothing and writes nothing. */
export const planImport = (workbook: Workbook, map: ExerciseMap): Plan => {
  const errors: Issue[] = [];
  const sessionLines = linesOf(workbook, "Sessions", errors);
  const sheetErrors = errors.length;
  const setLines = linesOf(workbook, "Sets", errors);
  // How many done rows each Session ID has in Sets. Only a Sets sheet that was read can show that rows are missing.
  const doneRows = errors.length === sheetErrors ? new Map<string, number>() : null;
  for (const line of doneRows ? setLines : []) {
    const ref = refOf(line.cells.ref);
    if (DONE.get(text(line.cells.done).toLowerCase())) doneRows!.set(ref, (doneRows!.get(ref) ?? 0) + 1);
  }

  const refs = new Set<string>(); // every Session ID in Sessions, including rows with errors
  const heads = new Map<string, Head>();
  for (const line of sessionLines) {
    const { row, cells } = line;
    const report = reporter(errors, "Sessions", line);
    const before = errors.length;
    const ref = refOf(cells.ref);
    if (!ref) report("ref", "empty");
    else if (!UUID.test(ref)) report("ref", "not a uuid");
    else if (refs.has(ref)) report("ref", "duplicate");
    if (ref) refs.add(ref);
    const date = dateOf(cells.date);
    if (date === null) report("date", "not a date");
    const label = text(cells.workout);
    if (!label) report("workout", "empty");
    // A stored session is sealed, so a done set missing from Sets could never be added later. More done rows than
    // Done sets says, and Total reps, are only cross-checked (derived_total_mismatch).
    // Done sets decides whether the session is complete, so a count that does not read as one ("2,0") blocks too.
    const declared = blank(cells.doneSets) ? 0 : Number(text(cells.doneSets));
    if (!Number.isInteger(declared) || declared < 0 || declared > MAX_INTEGER) report("doneSets", "not a whole number from 0 to 2147483647");
    else if (doneRows && declared > (doneRows.get(ref) ?? 0)) report("doneSets", "more than the done rows in Sets");
    // Kept exactly as written, spaces and line breaks included. A cell with nothing but spaces is no note.
    const recovery = blank(cells.recovery) ? null : str(cells.recovery!);
    const note = blank(cells.notes) ? null : str(cells.notes!);
    for (const [key, value] of [
      ["workout", label],
      ["recovery", recovery],
      ["notes", note],
    ] as const) {
      if (value !== null && unstorableText(value)) report(key, "has a character the database cannot store");
    }
    if (errors.length > before || date === null) continue;
    heads.set(ref, { ref, row, date, label, letter: isLetter(label) ? label : null, recovery, note, doneSets: cells.doneSets, totalReps: cells.totalReps });
  }

  const drafts = new Map<string, Draft[]>();
  const keys = new Set<string>();
  const unmapped = new Set<string>();
  for (const line of setLines) {
    const { row, cells } = line;
    const report = reporter(errors, "Sets", line);
    const before = errors.length;
    const ref = refOf(cells.ref);
    const head = heads.get(ref);
    if (!refs.has(ref)) report("ref", "not in Sessions");
    const date = dateOf(cells.date);
    if (date === null) report("date", "not a date");
    else if (head && date !== head.date) report("date", "differs from its session");
    const label = text(cells.workout);
    if (!label) report("workout", "empty");
    else if (head && label !== head.label) report("workout", "differs from its session");
    const name = text(cells.exercise);
    if (!name) report("exercise", "empty");
    else if (unstorableText(name)) report("exercise", "has a character the database cannot store");
    const setNo = whole(cells.set, 1);
    if (setNo === null) report("set", "not a whole number from 1");
    else if (name && keys.has(JSON.stringify([ref, name, setNo]))) report("set", "duplicate");
    keys.add(JSON.stringify([ref, name, setNo]));
    const done = DONE.get(text(cells.done).toLowerCase());
    if (done === undefined) report("done", "not Yes or No");
    const weight = positive(cells.weight);
    if (cells.weight === null) {
      if (done) report("weight", "blank on a done set");
    } else if (weight === null) report("weight", "not a number above 0");
    const reps = whole(cells.reps, 0);
    if (cells.reps === null) {
      if (done) report("reps", "blank on a done set");
    } else if (reps === null) report("reps", "not a whole number from 0 to 2147483647");
    if (errors.length > before || !head || setNo === null || done === undefined) continue;

    const sets = drafts.get(ref) ?? [];
    drafts.set(ref, sets);
    // Exercises are numbered in the order they first appear in the session.
    const exerciseOrder = sets.find((d) => d.set.exerciseName === name)?.set.exerciseOrder ?? new Set(sets.map((d) => d.set.exerciseName)).size + 1;
    const mapped = map.get(name);
    const exerciseId = mapped?.id ?? null;
    if (exerciseId === null) unmapped.add(name);
    sets.push({ ref, dumbbell: mapped?.dumbbell ?? DUMBBELL.test(name), set: { row, exerciseName: name, exerciseId, exerciseOrder, setNo, weight, reps, done } });
  }

  const ordered = [...heads.values()].sort((a, b) => a.date.localeCompare(b.date) || a.row - b.row);
  const suspects = perHand(ordered.map((h) => drafts.get(h.ref) ?? []));
  const flags: Flag[] = [];
  const sessions = ordered.map(({ doneSets, totalReps, ...head }): ImportSession => {
    const { ref, row, label, letter } = head;
    if (letter === null) flags.push({ kind: "non_rotation_label", sheet: "Sessions", row, ref, label });
    const sets = drafts.get(ref) ?? [];
    const done = sets.filter((d) => d.set.done);
    const derivedDoneSets = done.length;
    const derivedTotalReps = done.reduce((sum, d) => sum + (d.set.reps ?? 0), 0);
    // A count typed as text ("3") is read as its number, as the blocking Done sets check reads it.
    const differs = (cell: Cell, derived: number) => !blank(cell) && Number(text(cell)) !== derived;
    if (differs(doneSets, derivedDoneSets) || differs(totalReps, derivedTotalReps)) {
      flags.push({ kind: "derived_total_mismatch", sheet: "Sessions", row, ref, doneSets, derivedDoneSets, totalReps, derivedTotalReps });
    }
    return {
      ...head,
      // A weight is never rewritten. A dumbbell weight is the combined weight unless the set looks logged per hand.
      sets: sets.map((d) => ({ ...d.set, weightBasis: d.dumbbell && d.set.weight !== null && !suspects.has(d) ? "combined" : null })),
    };
  });
  for (const [{ ref, set }, suspect] of [...suspects].sort(([a], [b]) => a.set.row - b.set.row)) {
    flags.push({ kind: "possible_per_hand", sheet: "Sets", row: set.row, ref, exercise: set.exerciseName, ...suspect });
  }
  for (const { ref, set } of ordered.flatMap((h) => drafts.get(h.ref) ?? []).sort((a, b) => a.set.row - b.set.row)) {
    if (!set.done && (set.weight !== null || set.reps !== null)) {
      flags.push({ kind: "not_done_with_values", sheet: "Sets", row: set.row, ref, exercise: set.exerciseName, weight: set.weight, reps: set.reps });
    }
  }
  return { sessions, errors, flags, unmappedNames: [...unmapped], rows: { Sessions: sessionLines.length, Sets: setLines.length } };
};

// ---- Boundary ----

/**
 * A workbook whose dates count from 1904 says so with date1904 on workbookPr. read-excel-file reads only "1" as true,
 * so a file that spells it "true" would have every date read 1462 days early. Such a file is refused.
 */
const MISREAD_DATES = /<(?:[^\s<>:/]+:)?workbookPr\b[^>]*\bdate1904\s*=\s*["'](?!(?:0|1|false)["'])/;
/** A cell typed as a date (t="d") and its text value, after the formula that computed it, if any. */
const TYPED_DATE =
  /<(?:[^\s<>:/]+:)?c\b[^>]*\bt\s*=\s*["']d["'][^>]*>(?:\s*<(?:[^\s<>:/]+:)?f\b[^>]*?(?:\/>|>[^<]*<\/(?:[^\s<>:/]+:)?f>))?\s*<(?:[^\s<>:/]+:)?v>([^<]*)</g;
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** XML text with its character and entity references decoded, as the reader sees it. */
const decodeXml = (text: string): string =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (ref, hex: string | undefined, dec: string | undefined, name: string | undefined) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : (ENTITIES[name!] ?? ref),
  );
/** The value of attribute `name` (a pattern) in the start tag `tag`. */
const attribute = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1];

type Target = { readonly id: string | undefined; readonly type: string; readonly path: string };
/** Each part the workbook's relationships name: its id, its type (the full Type URI) and its archive path. */
const workbookTargets = (relsXml: string): Target[] =>
  [...relsXml.matchAll(/<(?:[^\s<>:/]+:)?Relationship\b[^>]*>/g)].flatMap(([tag]) => {
    // Attribute values may hold character references (shared&#83;trings.xml); the archive names the decoded path.
    const raw = attribute(tag, "Target");
    const target = raw === undefined ? undefined : decodeXml(raw);
    const path = target === undefined ? null : target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    return path === null ? [] : [{ id: attribute(tag, "Id"), type: decodeXml(attribute(tag, "Type") ?? ""), path }];
  });

/**
 * The archive paths of the Sessions and Sets worksheets, found through the workbook's sheet list and its relationships.
 * Null when either cannot be found, so the caller checks every worksheet instead.
 */
const sheetParts = (workbookXml: string, targets: readonly Target[]): string[] | null => {
  const paths = (Object.keys(COLUMNS) as SheetName[]).map((sheet) => {
    const tag = [...workbookXml.matchAll(/<(?:[^\s<>:/]+:)?sheet\b[^>]*>/g)].find(([t]) => decodeXml(attribute(t, "name") ?? "") === sheet)?.[0];
    const id = tag ? attribute(tag, "[\\w.-]+:id") : undefined;
    return (tag && targets.find((t) => t.id === id)?.path) ?? null;
  });
  return paths.every((path): path is string => path !== null) ? paths : null;
};
/**
 * The most cells the Sessions and Sets sheets may span. The reader builds a full grid out to the furthest cell, so one
 * stray value pasted far away (XFD1048576) would need billions of entries. A real export spans a few thousand.
 */
const MAX_GRID_CELLS = 10_000_000;
const CELL_REF = /<(?:[^\s<>:/]+:)?(?:c\b[^>]*\br|dimension\b[^>]*\bref)\s*=\s*["'](?:[A-Z]+\d+:)?([A-Z]+)(\d+)["']/g;
/** The 1-based column number of column letters: A is 1, Z is 26, AA is 27. */
const columnNumber = (letters: string): number => [...letters].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0);
/** A cell typed as an error (t="e"): its column letters, row and error text. */
const ERROR_CELL =
  /<(?:[^\s<>:/]+:)?c\b(?=[^>]*\bt\s*=\s*["']e["'])[^>]*\br\s*=\s*["']([A-Z]+)(\d+)["'][^>]*>(?:\s*<(?:[^\s<>:/]+:)?f\b[^>]*?(?:\/>|>[^<]*<\/(?:[^\s<>:/]+:)?f>))?\s*(?:<(?:[^\s<>:/]+:)?v>([^<]*)<)?/g;
/** The rows times the columns out to the furthest cell or dimension that `xml` names. */
const gridCells = (xml: string): number => {
  let [rows, columns] = [0, 0];
  for (const [, letters, row] of xml.matchAll(CELL_REF)) {
    rows = Math.max(rows, Number(row));
    columns = Math.max(columns, columnNumber(letters!));
  }
  return rows * columns;
};
/** Whether a typed date's text starts with a real calendar day. The reader would roll 2026-02-30 over to 2 March. */
const realDay = (value: string): boolean => {
  const ymd = /^\s*(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!ymd) return true; // Not a calendar date at all: the reader gives no Date, and the row fails "not a date".
  const [y, m, d] = ymd.slice(1).map(Number) as [number, number, number];
  const day = new Date(Date.UTC(y, m - 1, d));
  return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d;
};

/**
 * The sheets planImport reads, and no other, so an unreadable Progress sheet changes nothing. A missing one is left out.
 * The file is read once, so both sheets come from the same version of it.
 */
const readWorkbook = async (path: string): Promise<{ workbook: Workbook } | { refused: string }> => {
  const bytes = await readFile(path);
  const index = unzipSync(bytes, { filter: (file) => file.name === "xl/workbook.xml" || file.name === "xl/_rels/workbook.xml.rels" });
  const workbookXml = strFromU8(index["xl/workbook.xml"] ?? new Uint8Array());
  if (MISREAD_DATES.test(workbookXml)) {
    return { refused: "Refusing to read the input file: it marks its 1904 date system in a form the reader misreads. Save it again from Excel or Sheets." };
  }
  // Only Sessions and Sets are unpacked, checked and read, so Progress changes nothing, even when its data is corrupt.
  // When they cannot be found, every sheet is.
  const targets = workbookTargets(strFromU8(index["xl/_rels/workbook.xml.rels"] ?? new Uint8Array()));
  const resolved = sheetParts(workbookXml, targets);
  const isSheet = (name: string) => /^xl\/worksheets\/[^/]+\.xml$/.test(name);
  // What the reader uses and nothing more: the package index, the workbook, its relationships, the two sheets, and the
  // styles and shared strings, at the paths the relationships give, or at their usual paths when a relationship is missing. Other sheets, chart sheets,
  // images and drawings are never unpacked, so damage there changes nothing.
  // Matched on the whole Type URI, Transitional or Strict, so an extension whose type merely ends the same is not taken.
  const relationship = (name: string) => [
    `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${name}`,
    `http://purl.oclc.org/ooxml/officeDocument/relationships/${name}`,
  ];
  const used = Object.entries({ styles: "xl/styles.xml", sharedStrings: "xl/sharedStrings.xml" }).map(
    ([name, usual]) => targets.find((t) => relationship(name).includes(t.type))?.path ?? usual,
  );
  const packageParts = ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels"];
  const keep = resolved && new Set([...packageParts, ...used, ...resolved]);
  const parts = unzipSync(bytes, { filter: (file) => keep === null || keep.has(file.name) });
  const checked = resolved ?? Object.keys(parts).filter(isSheet);
  const sheetXml = checked.flatMap((name) => (parts[name] ? [strFromU8(parts[name])] : []));
  if (sheetXml.some((xml) => gridCells(xml) > MAX_GRID_CELLS)) {
    return { refused: "Refusing to read the input file: a cell lies far outside the data. Clear stray cells and save it again." };
  }
  if (sheetXml.some((xml) => [...xml.matchAll(TYPED_DATE)].some(([, value]) => !realDay(decodeXml(value!))))) {
    return { refused: "Refusing to read the input file: a cell typed as a date is not a real calendar day." };
  }
  // The reader gives an error cell as empty, so error cells are found in the XML and marked in what it returns.
  const errorCells = sheetXml.map((xml) =>
    [...xml.matchAll(ERROR_CELL)].map(([, letters, row, value]) => ({ row: Number(row), column: columnNumber(letters!), code: decodeXml(value ?? "#ERROR") })),
  );
  if (resolved === null && errorCells.some((found) => found.length > 0)) {
    return { refused: "Refusing to read the input file: a cell holds a spreadsheet error, and its Sessions and Sets sheets cannot be told apart." };
  }
  const archive = resolved === null ? bytes : zipSync(parts);
  const read = (sheet: SheetName, i: number) =>
    // trim: false keeps Recovery and Notes as written. Every other cell is trimmed where it is read.
    readSheet(archive, sheet, { trim: false }).then(
      (data) => {
        const rows: Cell[][] = data.map((r) => [...r]);
        for (const { row, column, code } of errorCells[i] ?? []) {
          while (rows.length < row) rows.push([]);
          const cells = rows[row - 1]!;
          while (cells.length < column) cells.push(null);
          cells[column - 1] = new SheetError(code);
        }
        return [[sheet, rows] as const];
      },
      (error: unknown) => {
        if (error instanceof SheetNotFoundError) return [];
        throw error;
      },
    );
  // A date typed as text with no zone (t="d", "2026-01-05T00:30:00") is read in the machine's zone, so the read runs in
  // UTC: the same file gives the same dates on every machine. Serial dates are UTC already.
  const zone = process.env.TZ;
  process.env.TZ = "UTC";
  try {
    return { workbook: Object.fromEntries((await Promise.all((Object.keys(COLUMNS) as SheetName[]).map(read))).flat()) };
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const catalogId = (value: unknown): value is string => typeof value === "string" && value !== "" && !unstorableText(value);

/**
 * Whether any object in JSON `text` names a key twice. JSON.parse keeps only the last of a repeated key, so a name
 * mapped twice, or an entry with two "dumbbell" fields, would silently lose the first. Names that match only once
 * trimmed are parseMap's to refuse.
 */
const repeatsKey = (text: string): boolean => {
  const objects: (Set<string> | null)[] = []; // one entry per open { (a Set of its keys) or [ (null)
  const colon = /\s*:/y;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      colon.lastIndex = end + 1;
      const keys = objects.at(-1);
      if (keys && colon.test(text)) {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        if (keys.has(key)) return true;
        keys.add(key);
      }
      i = end;
    } else if (c === "{") objects.push(new Set());
    else if (c === "[") objects.push(null);
    else if (c === "}" || c === "]") objects.pop();
  }
  return false;
};

/**
 * The --map file's entries, or null when any entry is not a catalog id or { id?, dumbbell? }, or two names are one
 * once trimmed. Names are trimmed, like the exercise names read from the sheet.
 */
const parseMap = (json: unknown): ExerciseMap | null => {
  if (!isObject(json)) return null;
  const map = new Map<string, { id: string | null; dumbbell: boolean | null }>();
  for (const [key, entry] of Object.entries(json)) {
    const name = key.trim();
    if (map.has(name)) return null;
    if (catalogId(entry)) map.set(name, { id: entry, dumbbell: null });
    else if (
      isObject(entry) &&
      Object.keys(entry).every((k) => k === "id" || k === "dumbbell") &&
      (entry.id === undefined || catalogId(entry.id)) &&
      (entry.dumbbell === undefined || typeof entry.dumbbell === "boolean")
    ) {
      map.set(name, { id: entry.id ?? null, dumbbell: entry.dumbbell ?? null });
    } else return null;
  }
  return map;
};

type Mode = { readonly apply: false } | { readonly apply: true; readonly backup: string };
type Args = { readonly file: string; readonly mode: Mode; readonly map: string | null; readonly report: string | null; readonly offline: boolean };

const USAGE = "Usage: bun scripts/import-xlsx.ts <file.xlsx> [--dry-run | --apply --backup <file>] [--map <json>] [--report <path>] [--offline]";

const parseArgs = (args: readonly string[]): Args | { refused: string } => {
  let parsed;
  try {
    parsed = parseFlags({
      args: [...args],
      allowPositionals: true,
      options: {
        "dry-run": { type: "boolean" },
        apply: { type: "boolean" },
        backup: { type: "string" },
        map: { type: "string" },
        report: { type: "string" },
        offline: { type: "boolean" },
      },
    });
  } catch {
    return { refused: USAGE };
  }
  const { values, positionals } = parsed;
  const [file, ...extra] = positionals;
  if (!file || extra.length > 0 || (values.apply && values["dry-run"])) return { refused: USAGE };
  if (values.apply && values.offline) return { refused: "--offline checks the file only, so it cannot --apply." };
  if (values.apply && !values.backup) return { refused: "--apply needs --backup <file>, written by bun scripts/backup.ts in the last 60 minutes." };
  if (!values.apply && values.backup) return { refused: "--backup goes with --apply." };
  return {
    file,
    mode: values.apply && values.backup ? { apply: true, backup: values.backup } : { apply: false },
    map: values.map ?? null,
    report: values.report ?? null,
    offline: values.offline ?? false,
  };
};

/** Whether `at` (ms) is at most BACKUP_MAX_AGE_MS before `now` and at most BACKUP_MAX_AHEAD_MS after it. */
const recent = (at: number, now: Date): boolean => {
  const age = now.getTime() - at;
  return age <= BACKUP_MAX_AGE_MS && -age <= BACKUP_MAX_AHEAD_MS;
};

const STALE_BACKUP = "Refusing to apply: the backup was not written in the last 60 minutes. Take a new one.";

/**
 * Why `path` is not a fresh backup from scripts/backup.ts, or when it stops being fresh: a file written and exported
 * in the last 60 minutes, with the app's session list and every table. Whether it is a backup of the database to import
 * into is not checked.
 */
const freshBackup = async (given: string, now: Date): Promise<{ refused: string } | { expires: number }> => {
  // The file a link points at is the backup, so its own name is the one that must not be a .partial- name.
  const path = await realpath(given).catch(() => given);
  if (isPartialBackup(path)) return { refused: "Refusing to apply: the backup is a .partial- file that bun scripts/backup.ts never finished. Take a new one." };
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return { refused: "Refusing to apply: the backup is not a file. Run bun scripts/backup.ts --out <file> first." };
  if (!recent(info.mtimeMs, now)) return { refused: STALE_BACKUP };
  const json: unknown = await readFile(path, "utf8")
    .then(JSON.parse)
    .catch(() => null);
  const { app, schemaVersion, exportedAt, sessions, tables } = isObject(json) ? json : {};
  const shaped = app === "bend" && schemaVersion === 1 && typeof exportedAt === "string" && Array.isArray(sessions);
  if (!shaped || !isObject(tables) || !TABLES.every((table) => Array.isArray(tables[table]))) {
    return { refused: "Refusing to apply: the backup is not one written by bun scripts/backup.ts." };
  }
  const exported = Date.parse(exportedAt);
  if (!recent(exported, now)) return { refused: STALE_BACKUP };
  // It stops being fresh 60 minutes after the older of its two times, both read above.
  return { expires: Math.min(info.mtimeMs, exported) + BACKUP_MAX_AGE_MS };
};

/** The error code of a failed file operation, such as EACCES. Never its message: it names the path. */
const errno = (error: unknown): string => {
  const { code } = isObject(error) ? error : {};
  return typeof code === "string" ? code : "no error code";
};

/**
 * The SQLSTATE of an error Postgres returned, or null for any other error. Postgres sends a severity with every error;
 * a lost connection (ECONNRESET, EPIPE) has a code but no severity.
 */
const postgresCode = (error: unknown): string | null => {
  const { code, severity } = isObject(error) ? error : {};
  return typeof severity === "string" && typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : null;
};

/** The SQLSTATE and constraint of a database error. Never its message: Postgres quotes the failing row's values. */
const sqlState = (error: unknown): string => {
  const code = postgresCode(error);
  const { constraint } = isObject(error) ? error : {};
  return [code ? `SQLSTATE ${code}` : "no SQLSTATE", typeof constraint === "string" && constraint ? `constraint ${constraint}` : null].filter(Boolean).join(", ");
};

// ---- Shell ----

const PRESENT = "select source_ref from sessions where source = 'import_xlsx' and source_ref = any($1::text[])";

/**
 * One session and its sets in one statement, so they share a transaction as the seal trigger requires and a
 * session lands whole or not at all. A session stored already, by an earlier run or a concurrent one, inserts nothing.
 */
const INSERT_SESSION = `
  with s as (
    insert into sessions (source, source_ref, date, label, letter, recovery, note)
    values ('import_xlsx', $1, $2, $3, $4, $5, $6)
    on conflict (source, source_ref) do nothing
    returning id
  ), sets as (
    insert into session_sets (session_id, exercise_order, exercise_id, exercise_name, set_no, weight, weight_basis, reps, rir, done)
    select s.id, x.exercise_order, x.exercise_id, x.exercise_name, x.set_no, x.weight, x.weight_basis, x.reps, null, x.done
    from s cross join jsonb_to_recordset($7::jsonb) as x(exercise_order int, exercise_id text, exercise_name text, set_no int, weight numeric, weight_basis text, reps int, done boolean)
    returning 1
  )
  select (select count(*) from s)::int as sessions, (select count(*) from sets)::int as sets`;

const insertParams = (s: ImportSession): unknown[] => [
  s.ref,
  s.date,
  s.label,
  s.letter,
  s.recovery,
  s.note,
  JSON.stringify(
    s.sets.map((x) => ({
      exercise_order: x.exerciseOrder,
      exercise_id: x.exerciseId,
      exercise_name: x.exerciseName,
      set_no: x.setNo,
      weight: x.weight,
      weight_basis: x.weightBasis,
      reps: x.reps,
      done: x.done,
    })),
  ),
];

const OFFLINE = "not checked (offline)";
type Tally = { readonly plan: Plan; readonly present: ReadonlySet<string> | null };
const sets = (plan: Plan) => plan.sessions.flatMap((s) => s.sets);
const flagged = (plan: Plan, kind: Flag["kind"]) => plan.flags.filter((f) => f.kind === kind).length;
/** The dry run's summary, in print order. Counts only: names, weights, dates, notes and session ids stay in the report. */
const SUMMARY: readonly (readonly [string, (t: Tally) => number | string])[] = [
  ["sessions in file", ({ plan }) => plan.rows.Sessions],
  ["would insert", ({ plan, present }) => (present ? plan.sessions.filter((s) => !present.has(s.ref)).length : OFFLINE)],
  ["already present", ({ plan, present }) => (present ? plan.sessions.filter((s) => present.has(s.ref)).length : OFFLINE)],
  ["sets in file", ({ plan }) => plan.rows.Sets],
  ["sets done", ({ plan }) => sets(plan).filter((s) => s.done).length],
  ["sets not done", ({ plan }) => sets(plan).filter((s) => !s.done).length],
  ["sessions A", ({ plan }) => plan.sessions.filter((s) => s.letter === "A").length],
  ["sessions B", ({ plan }) => plan.sessions.filter((s) => s.letter === "B").length],
  ["sessions C", ({ plan }) => plan.sessions.filter((s) => s.letter === "C").length],
  ["non-rotation sessions", ({ plan }) => flagged(plan, "non_rotation_label")],
  ["unmapped exercise names", ({ plan }) => plan.unmappedNames.length],
  ["possible_per_hand flags", ({ plan }) => flagged(plan, "possible_per_hand")],
  ["derived-total mismatches", ({ plan }) => flagged(plan, "derived_total_mismatch")],
  ["not-done sets with weight or reps", ({ plan }) => flagged(plan, "not_done_with_values")],
  ["validation errors", ({ plan }) => plan.errors.length],
];

export type Io = { connect(url: string): Db; now(): Date; print(line: string): void; warn(line: string): void };
const defaultIo: Io = { connect: neonDb, now: () => new Date(), print: (line) => console.log(line), warn: (line) => console.error(line) };

export const main = async (args: readonly string[], env: Readonly<Record<string, string | undefined>>, io: Io = defaultIo): Promise<number> => {
  const refuse = (message: string): number => {
    io.warn(message);
    return 2;
  };
  const parsed = parseArgs(args);
  if ("refused" in parsed) return refuse(parsed.refused);
  const { file, mode, offline } = parsed;

  // No message names a path: a spreadsheet, report or backup is often named after a person and a date.
  const input = await realpath(file).catch(() => null);
  if (input === null) return refuse("Cannot find the input file.");
  const inputInside = await insideRepo(input);
  if (inputInside === null) return refuse(`Refusing to read the input file: ${UNCHECKED}`);
  if (inputInside) return refuse("Refusing to read the input file: it is inside the repository. Keep the spreadsheet outside it.");
  let report: string | null = null;
  if (parsed.report !== null) {
    report = await newFilePath(parsed.report);
    if (report === null) return refuse("The folder for the report does not exist.");
    const reportInside = await insideRepo(report);
    if (reportInside === null) return refuse(`Refusing to write the report: ${UNCHECKED}`);
    if (reportInside) return refuse("Refusing to write the report: it is inside the repository. Write reports outside it.");
    if (await lstat(report).catch(() => null)) return refuse("Refusing to overwrite the report: it already exists.");
  }
  let map: ExerciseMap = new Map();
  if (parsed.map !== null) {
    const read = await readFile(parsed.map, "utf8")
      .then((text) => {
        const json: unknown = JSON.parse(text);
        return repeatsKey(text) ? null : parseMap(json);
      })
      .catch(() => null);
    if (read === null) return refuse('--map must be a JSON file that maps each exercise name to a catalog id or to { "id"?: string, "dumbbell"?: boolean }.');
    map = read;
  }
  const url = env.BEND_IMPORT_DATABASE_URL || null;
  if (!offline && url === null) return refuse("Set BEND_IMPORT_DATABASE_URL to the database to import into, or pass --offline to check the file only.");
  let backupExpires = Infinity;
  if (mode.apply) {
    const fresh = await freshBackup(mode.backup, io.now());
    if ("refused" in fresh) return refuse(fresh.refused);
    backupExpires = fresh.expires;
  }
  const read = await readWorkbook(input).catch(() => null);
  if (read === null) return refuse("Cannot read the input file as an .xlsx workbook.");
  if ("refused" in read) return refuse(read.refused);
  const { workbook } = read;

  const plan = planImport(workbook, map);
  const db = offline || url === null ? null : io.connect(url);
  let present: ReadonlySet<string> | null = null;
  if (db) {
    try {
      const [rows] = await db.readOnlySnapshot([{ text: PRESENT, params: [plan.sessions.map((s) => s.ref)] }]);
      present = new Set((rows ?? []).map((r) => String(r.source_ref)));
    } catch (error) {
      io.warn(`Could not look up the sessions already imported (${sqlState(error)}).`);
      return 1;
    }
  }
  const summary = SUMMARY.map(([label, count]) => [label, count({ plan, present })] as const);
  for (const [label, n] of summary) io.print(`${label}: ${n}`);
  if (report !== null) {
    const status = (ref: string) => (present === null ? "unchecked" : present.has(ref) ? "already_present" : "would_insert");
    const sessions = plan.sessions.map(({ ref, row }) => ({ ref, sheet: "Sessions", row, status: status(ref) }));
    const { errors, flags, unmappedNames } = plan;
    const json = `${JSON.stringify({ summary: Object.fromEntries(summary), errors, flags, unmappedNames, sessions }, null, 2)}\n`;
    // The folder was checked before the lookup. Check it again now, so a folder swapped for a link meanwhile is caught.
    if ((await newFilePath(parsed.report!)) !== report || (await insideRepo(report)) !== false) {
      return refuse("Refusing to write the report: its folder changed after it was checked. Nothing was inserted.");
    }
    try {
      // wx: never replace a file. 0600: the report names exercises and holds weights, dates and notes.
      const handle = await open(report, "wx", 0o600);
      try {
        await handle.writeFile(json);
      } finally {
        await handle.close();
      }
    } catch (error) {
      return refuse(`Could not write the report (${errno(error)}). Nothing was inserted.`);
    }
  } else if (plan.errors.length > 0 || plan.flags.length > 0) {
    io.warn("Pass --report <file>, outside the repository, to list the rows behind these counts.");
  }
  // An offline run is never an apply: parseArgs refuses --offline with --apply.
  if (!mode.apply || db === null || present === null) return plan.errors.length > 0 ? 1 : 0;
  if (plan.errors.length > 0) return refuse(`Refusing to apply: the file has ${plan.errors.length} validation errors. Nothing was inserted.`);

  const missing = plan.sessions.filter((s) => !present.has(s.ref));
  let inserted = 0;
  let skipped = plan.sessions.length - missing.length;
  let failed: string | null = null;
  for (const session of missing) {
    // The backup must still be under 60 minutes old when each session goes in, not only when the run started.
    if (io.now().getTime() > backupExpires) {
      failed = `Stopped at Sessions row ${session.row}: the backup is now more than 60 minutes old. Take a new one and rerun.`;
      break;
    }
    try {
      const [result] = await db.query(INSERT_SESSION, insertParams(session));
      if (Number(result?.sessions ?? 0) === 1) inserted++;
      else skipped++;
    } catch (error) {
      // Only Postgres gives a SQLSTATE, and then the statement, so the whole session, was rolled back. Without one the
      // reply may have been lost after the commit. Class 08 (connection exception) and 40003 (statement completion
      // unknown) say outright that the outcome is unknown.
      const code = postgresCode(error);
      const refused = code !== null && !code.startsWith("08") && code !== "40003";
      failed = refused
        ? `Stopped at Sessions row ${session.row}: the database refused it (${sqlState(error)}). Nothing from that session was stored. Rerun to continue.`
        : `Stopped at Sessions row ${session.row}: no answer from the database (${sqlState(error)}), so whether that session was stored is unknown. A rerun skips it if it was. Rerun to continue.`;
      break;
    }
  }
  io.print(`inserted: ${inserted}`);
  io.print(`skipped (already present): ${skipped}`);
  if (failed === null) return 0;
  io.warn(failed);
  return 1;
};

if (import.meta.main) process.exitCode = await main(process.argv.slice(2), process.env);
