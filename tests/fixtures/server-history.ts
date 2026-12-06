import { sessionKey } from "../../src/app/backup.ts";
import type { LoggedSession } from "../../src/engine/types.ts";

/** A row of GET /api/sessions (server/history.ts): the key is the client key as JSON. */
export type ServerRow = { readonly seq: number; readonly source: string; readonly key: unknown };

/** A synced session as GET /api/sessions sends it: its seq and its client key, as JSON. */
export const synced = (seq: number, s: LoggedSession): ServerRow => ({ seq, source: "sync", key: JSON.parse(sessionKey(s)) });

/** A spreadsheet row as GET /api/sessions sends it: no key, and its sheet when given. */
export const sheet = (seq: number, body?: unknown): ServerRow => ({ seq, source: "import_xlsx", key: null, ...(body === undefined ? {} : { sheet: body }) });

/** A sheet as server/history.ts builds it: each exercise [exercise id or null, name, [[weight text, reps], ...]]. */
export const sheetBody = (date: string, letter: string | null, ...exercises: [id: string | null, name: string, sets: [string, number][]][]) => ({
  date,
  letter,
  exercises: exercises.map(([exerciseId, name, sets]) => ({ exerciseId, name, sets })),
});

/** A GET /api/sessions reply. */
export const reply = (sessions: readonly { readonly seq: number }[], more = false) => ({ sessions, next: more ? (sessions.at(-1)?.seq ?? null) : null });
