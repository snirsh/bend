import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Db, Row } from "../../server/db.ts";

const root = new URL("../../", import.meta.url);
const folder = new URL("db/migrations/", root);
/** db/migrations/*.sql in name order, the order the owner runs them. */
export const migrations: readonly string[] = readdirSync(folder)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => readFileSync(new URL(name, folder), "utf8"));
export const migrationSql = migrations.join("\n");
export const grantsSql = readFileSync(new URL("db/grants.sql", root), "utf8");

export type Role = "bend_app" | "bend_trainer";

/**
 * A fresh in-memory Postgres with the migrations and grants applied, as the owner. The owner may run grants.sql
 * between migrations: `grantsAfter` is how many migrations come before it (all of them by default).
 */
export const migratedPglite = async (grantsAfter = migrations.length): Promise<PGlite> => {
  const pg = new PGlite();
  for (const sql of migrations.slice(0, grantsAfter)) await pg.exec(sql);
  await pg.exec("create role bend_app login; create role bend_trainer login;");
  await pg.exec(grantsSql);
  for (const sql of migrations.slice(grantsAfter)) await pg.exec(sql);
  return pg;
};

/**
 * `Db` over PGlite. With `role`, every statement runs as that login role (SET SESSION AUTHORIZATION), so grants
 * apply and audit_log names the role as they would in production. PGlite has one connection, so the calls are
 * serialised.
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
    await pg.exec(`set session authorization ${role}`);
    try {
      return await work();
    } finally {
      // RESET SESSION AUTHORIZATION does not return to the owner in PGlite; naming it does.
      await pg.exec("set session authorization postgres");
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
