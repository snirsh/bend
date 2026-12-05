import { describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Db } from "../../server/db.ts";
import { pgliteDb } from "../db/harness.ts";
import { fixturePlan } from "../fixtures/plan.ts";
import { softAuthenticator } from "./authenticator.ts";
import { browser, ENV, NOON, provisioned, register } from "./harness.ts";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const signedIn = async () => {
  const server = await provisioned();
  const tab = server.browser();
  await register(tab, softAuthenticator());
  return { ...server, tab, owner: pgliteDb(server.pg), trainer: pgliteDb(server.pg, "bend_trainer") };
};

const revision = (db: Db, row: { id?: string; author?: string; status?: string; reason?: string; basedOn?: string; effectiveWeek?: string; createdAt?: string }) =>
  db.query(
    `insert into plan_revisions (id, author, status, reason, plan, based_on, effective_week, created_at)
     values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5::jsonb, $6, $7, coalesce($8::timestamptz, now()))`,
    [
      row.id ?? null,
      row.author ?? "app",
      row.status ?? "proposed",
      row.reason ?? "Synthetic reason",
      JSON.stringify(fixturePlan),
      row.basedOn ?? null,
      row.effectiveWeek ?? null,
      row.createdAt ?? null,
    ],
  );

const note = (db: Db, row: { id?: string; author?: string; kind?: string; weekStart?: string | null; letter?: string; body?: string; createdAt?: string }) =>
  db.query(
    `insert into session_notes (id, author, kind, week_start, letter, body, created_at)
     values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, coalesce($7::timestamptz, now()))`,
    [
      row.id ?? null,
      row.author ?? "trainer",
      row.kind ?? "week",
      row.weekStart === undefined ? "2026-11-29" : row.weekStart,
      row.letter ?? null,
      row.body ?? "Synthetic week note.",
      row.createdAt ?? null,
    ],
  );

const checkin = (pg: PGlite, row: { date: string; sleep?: number; weight?: number; energy?: number; id?: string; createdAt?: string }) =>
  pg.query(
    `insert into checkins (id, date, sleep_hours, bodyweight_kg, energy, created_at)
     values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, coalesce($6::timestamptz, now()))`,
    [row.id ?? null, row.date, row.sleep ?? null, row.weight ?? null, row.energy ?? null, row.createdAt ?? null],
  );

describe("GET /api/progress", () => {
  test("signed out it is a 401 that carries none of the rows", async () => {
    const { browser: tab, pg } = await provisioned();
    await revision(pgliteDb(pg), { reason: "Hidden reason" });
    await note(pgliteDb(pg), { body: "Hidden note" });
    await checkin(pg, { date: "2026-12-01", sleep: 7 });
    expect(await tab().get("/api/progress")).toEqual({ status: 401, body: { error: "not signed in" }, cookies: [] });
  });

  test("is a 503 until the server is provisioned, and opens no database", async () => {
    const opened: string[] = [];
    const env = Object.fromEntries(Object.entries(ENV).filter(([name]) => name !== "DATABASE_URL"));
    const db = (url: string): Db => {
      opened.push(url);
      throw new Error("no database");
    };
    expect(await browser({ env, db, now: () => NOON }).get("/api/progress")).toMatchObject({ status: 503, body: { error: "not provisioned" } });
    expect(opened).toEqual([]);
  });

  test("is three empty lists on an empty database", async () => {
    const { tab } = await signedIn();
    expect(await tab.get("/api/progress")).toMatchObject({ status: 200, body: { revisions: [], weekNotes: [], checkins: [] } });
    expect(Object.keys((await tab.get("/api/progress")).body).sort()).toEqual(["checkins", "revisions", "weekNotes"]);
  });

  test("lists each revision without its plan, each week note and each check-in with sleep or bodyweight, newest first", async () => {
    const { tab, pg, owner } = await signedIn();
    await revision(owner, { id: id(1), author: "app", status: "active", reason: "Synthetic start", effectiveWeek: "2026-11-01", createdAt: "2026-11-01T00:00:00Z" });
    await revision(owner, { id: id(2), author: "snir", status: "proposed", reason: "Synthetic tweak", basedOn: id(1), createdAt: "2026-11-08T09:30:00Z" });
    await note(owner, { id: id(3), author: "trainer", weekStart: "2026-11-29", body: "Synthetic week.\nSecond line.", createdAt: "2026-11-29T08:00:00Z" });
    await note(owner, { id: id(4), author: "snir", weekStart: "2026-11-22", body: "Synthetic own note.", createdAt: "2026-11-22T08:00:00Z" });
    await note(owner, { kind: "pre", weekStart: null, letter: "A", body: "Synthetic pre note.", createdAt: "2026-11-30T08:00:00Z" });
    await checkin(pg, { date: "2026-11-30", sleep: 7.5, weight: 72.4 });
    await checkin(pg, { date: "2026-12-01", weight: 72.1 });
    await checkin(pg, { date: "2026-12-02", sleep: 6.25 });
    await checkin(pg, { date: "2026-12-03", energy: 3 });

    const { status, body } = await tab.get("/api/progress");
    expect(status).toBe(200);
    expect(body).toEqual({
      revisions: [
        {
          id: id(2),
          author: "snir",
          status: "proposed",
          reason: "Synthetic tweak",
          effectiveWeek: null,
          createdAt: "2026-11-08T09:30:00.000Z",
          basedOn: id(1),
          current: false,
        },
        {
          id: id(1),
          author: "app",
          status: "active",
          reason: "Synthetic start",
          effectiveWeek: "2026-11-01",
          createdAt: "2026-11-01T00:00:00.000Z",
          basedOn: null,
          current: true,
        },
      ],
      weekNotes: [
        { id: id(3), author: "trainer", weekStart: "2026-11-29", body: "Synthetic week.\nSecond line.", createdAt: "2026-11-29T08:00:00.000Z" },
        { id: id(4), author: "snir", weekStart: "2026-11-22", body: "Synthetic own note.", createdAt: "2026-11-22T08:00:00.000Z" },
      ],
      checkins: [
        { date: "2026-12-02", sleepHours: 6.25, bodyweightKg: null },
        { date: "2026-12-01", sleepHours: null, bodyweightKg: 72.1 },
        { date: "2026-11-30", sleepHours: 7.5, bodyweightKg: 72.4 },
      ],
    });
    for (const key of ["plan", "trainingDays", "slotsPerWeek"]) expect(body.revisions[0]).not.toHaveProperty(key);
  });

  test("shows the rows the trainer wrote", async () => {
    const { tab, trainer } = await signedIn();
    await revision(trainer, { author: "trainer", reason: "Synthetic proposal" });
    await note(trainer, { body: "Synthetic trainer week." });
    const { body } = await tab.get("/api/progress");
    expect(body.revisions).toEqual([
      expect.objectContaining({ author: "trainer", status: "proposed", reason: "Synthetic proposal", createdAt: expect.stringMatching(ISO) }),
    ]);
    expect(body.weekNotes).toEqual([expect.objectContaining({ author: "trainer", body: "Synthetic trainer week.", createdAt: expect.stringMatching(ISO) })]);
  });

  test("rows written at the same moment come newest id first, and check-ins sort by their date first", async () => {
    const { tab, pg, owner } = await signedIn();
    const at = "2026-11-10T10:00:00Z";
    await revision(owner, { id: id(11), createdAt: at });
    await revision(owner, { id: id(12), createdAt: at });
    await note(owner, { id: id(21), createdAt: at });
    await note(owner, { id: id(22), createdAt: at });
    await checkin(pg, { date: "2026-12-01", sleep: 5, createdAt: "2026-12-05T10:00:00Z" });
    await checkin(pg, { date: "2026-12-02", sleep: 6, createdAt: "2026-12-02T10:00:00Z" });
    await checkin(pg, { date: "2026-12-03", sleep: 7, createdAt: "2026-12-03T10:00:00Z", id: id(31) });
    await checkin(pg, { date: "2026-12-03", sleep: 8, createdAt: "2026-12-03T11:00:00Z", id: id(30) });
    await checkin(pg, { date: "2026-12-03", sleep: 9, createdAt: "2026-12-03T10:00:00Z", id: id(32) });
    const { body } = await tab.get("/api/progress");
    expect(body.revisions.map((r: { id: string }) => r.id)).toEqual([id(12), id(11)]);
    expect(body.weekNotes.map((n: { id: string }) => n.id)).toEqual([id(22), id(21)]);
    expect(body.checkins.map((c: { sleepHours: number }) => c.sleepHours)).toEqual([8, 9, 7, 6, 5]);
  });

  test("sends at most 30 revisions, 30 week notes and 90 check-ins, and check-ins with neither value take no place", async () => {
    const { tab, pg } = await signedIn();
    await pg.exec(`
      insert into plan_revisions (author, status, reason, plan, created_at)
        select 'app', 'proposed', 'Revision ' || i, '{}', timestamptz '2026-01-01T00:00:00Z' + i * interval '1 hour' from generate_series(1, 31) i;
      insert into session_notes (author, kind, week_start, body, created_at)
        select 'trainer', 'week', '2026-11-29', 'Week ' || i, timestamptz '2026-01-01T00:00:00Z' + i * interval '1 hour' from generate_series(1, 31) i;
      insert into checkins (date, sleep_hours) select date '2026-01-01' + i, 7 from generate_series(1, 91) i;
      insert into checkins (date, energy, note) select date '2026-06-01' + i, 3, 'Synthetic' from generate_series(1, 5) i;`);
    const { body } = await tab.get("/api/progress");
    expect(body.revisions.map((r: { reason: string }) => r.reason)).toEqual(Array.from({ length: 30 }, (_, i) => `Revision ${31 - i}`));
    expect(body.weekNotes.map((n: { body: string }) => n.body)).toEqual(Array.from({ length: 30 }, (_, i) => `Week ${31 - i}`));
    expect(body.checkins).toHaveLength(90);
    expect(body.checkins[0]).toEqual({ date: "2026-04-02", sleepHours: 7, bodyweightKg: null });
    expect(body.checkins.at(-1)).toEqual({ date: "2026-01-03", sleepHours: 7, bodyweightKg: null });
  });

  test("a check-in value too big or too small for a float sends null and fails nothing else", async () => {
    const { tab, pg, owner } = await signedIn();
    await revision(owner, { reason: "Synthetic kept" });
    await pg.exec(`
      insert into checkins (date, sleep_hours, bodyweight_kg) values
        ('2026-12-01', 7, '1e400'), ('2026-12-02', 7, '1e-400'), ('2026-12-03', '1e-400', 72), ('2026-12-04', null, '1e400'),
        ('2026-12-05', 6.123456789, 999.5), ('2026-12-06', null, 1000);`);
    const { status, body } = await tab.get("/api/progress");
    expect(status).toBe(200);
    expect(body.revisions).toEqual([expect.objectContaining({ reason: "Synthetic kept" })]);
    expect(body.checkins).toEqual([
      { date: "2026-12-05", sleepHours: 6.12, bodyweightKg: 999.5 },
      { date: "2026-12-03", sleepHours: 0, bodyweightKg: 72 },
      { date: "2026-12-02", sleepHours: 7, bodyweightKg: null },
      { date: "2026-12-01", sleepHours: 7, bodyweightKg: null },
    ]);
  });

  test("marks current the same revision the trainer feed calls the active plan, even within one millisecond", async () => {
    const { tab, owner } = await signedIn();
    // Microseconds apart: the reply's millisecond times are equal, and the lower id is the later row.
    await revision(owner, { id: id(2), status: "active", createdAt: "2026-11-10T10:00:00.000100Z" });
    await revision(owner, { id: id(1), status: "active", createdAt: "2026-11-10T10:00:00.000200Z" });
    await revision(owner, { id: id(3), status: "proposed", createdAt: "2026-11-11T10:00:00Z" });
    const { body: feed } = await tab.get("/api/trainer/feed");
    const { body } = await tab.get("/api/progress");
    expect(feed.activePlan.id).toBe(id(1));
    expect(body.revisions.map((r: { id: string; current: boolean }) => [r.id, r.current])).toEqual([
      [id(3), false],
      [id(1), true],
      [id(2), false],
    ]);
  });

  test("adds the current plan when 30 newer revisions push it out of the latest 30", async () => {
    const { tab, pg, owner } = await signedIn();
    await revision(owner, { id: id(1), status: "active", reason: "Synthetic current", createdAt: "2026-01-01T00:00:00Z" });
    await pg.exec(`
      insert into plan_revisions (author, status, reason, plan, created_at)
        select 'trainer', 'proposed', 'Proposal ' || i, '{}', timestamptz '2026-02-01T00:00:00Z' + i * interval '1 hour' from generate_series(1, 30) i;`);
    const { body } = await tab.get("/api/progress");
    expect(body.revisions).toHaveLength(31);
    expect(body.revisions.slice(0, 30).every((r: { current: boolean }) => !r.current)).toBe(true);
    expect(body.revisions.at(-1)).toMatchObject({ id: id(1), reason: "Synthetic current", current: true });
  });

  test("caps a reason and a note body at 2000 characters", async () => {
    const { tab, owner } = await signedIn();
    await revision(owner, { reason: "r".repeat(2500) });
    await note(owner, { body: "n".repeat(2500) });
    const { body } = await tab.get("/api/progress");
    expect(body.revisions[0].reason).toBe("r".repeat(2000));
    expect(body.weekNotes[0].body).toBe("n".repeat(2000));
  });
});
