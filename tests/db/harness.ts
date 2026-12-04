import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Db, Row } from "../../server/db.ts";

const root = new URL("../../", import.meta.url);
export const migrationSql = readFileSync(new URL("db/migrations/0001_init.sql", root), "utf8");
export const grantsSql = readFileSync(new URL("db/grants.sql", root), "utf8");

export type Role = "bend_app" | "bend_trainer";

/** A fresh in-memory Postgres with the migration and grants applied, as the owner. */
export const migratedPglite = async (): Promise<PGlite> => {
  const pg = new PGlite();
  await pg.exec(migrationSql);
  await pg.exec("create role bend_app login; create role bend_trainer login;");
  await pg.exec(grantsSql);
  return pg;
};

/**
 * `Db` over PGlite. With `role`, every statement runs under SET ROLE, so grants apply as they would
 * for that login role. PGlite has one connection, so the calls are serialised.
 */
export const pgliteDb = (pg: PGlite, role?: Role): Db => {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };
  const asRole = async <T>(work: () => Promise<T>): Promise<T> => {
    if (!role) return work();
    await pg.exec(`set role ${role}`);
    try {
      return await work();
    } finally {
      await pg.exec("reset role");
    }
  };
  return {
    query: (text, params = []) => serial(() => asRole(async () => (await pg.query<Row>(text, [...params])).rows)),
    readOnlySnapshot: (queries) =>
      serial(() =>
        asRole(() =>
          pg.transaction(async (tx) => {
            await tx.exec("set transaction isolation level repeatable read, read only");
            const out: Row[][] = [];
            for (const q of queries) out.push((await tx.query<Row>(q.text, [...(q.params ?? [])])).rows);
            return out;
          }),
        ),
      ),
  };
};
