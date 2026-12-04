import { neon } from "@neondatabase/serverless";

export type Row = Record<string, unknown>;
export type Query = { readonly text: string; readonly params?: readonly unknown[] };

/**
 * The one database seam. Production is Neon over HTTP; tests use PGlite (tests/db/harness.ts).
 * Every statement runs on its own, so a write that must be atomic is one statement.
 * SQL casts what it selects (`date::text`, `weight::float8`, `counter::text`) so both drivers return the same JS types.
 */
export type Db = {
  query(text: string, params?: readonly unknown[]): Promise<Row[]>;
  /** Runs the queries in one READ ONLY, REPEATABLE READ transaction and returns each one's rows. */
  readOnlySnapshot(queries: readonly Query[]): Promise<Row[][]>;
};

export const neonDb = (url: string): Db => {
  const sql = neon(url);
  return {
    query: (text, params = []) => sql.query(text, [...params]),
    readOnlySnapshot: (queries) =>
      sql.transaction(
        queries.map((q) => sql.query(q.text, [...(q.params ?? [])])),
        { readOnly: true, isolationLevel: "RepeatableRead" },
      ),
  };
};
