import { expect, test } from "bun:test";
import { autoUpdate, CHECK_EVERY_MS, RELOAD_AT_MOST_EVERY_MS, type Screen } from "../../src/app/auto-update.ts";

type Worker = { readonly build: string };

const page = ({ controller = { build: "a" } as Worker | null, storage = new Map<string, string>(), at = 1_000_000 } = {}) => {
  const clock = { now: at };
  const calls = { updates: 0, reloads: 0 };
  const timers: { at: number; run: () => void }[] = [];
  let current = controller;
  const updates = autoUpdate({
    controller: () => current,
    now: () => clock.now,
    update: () => void calls.updates++,
    reload: () => void calls.reloads++,
    later: (run, ms) => void timers.push({ at: clock.now + ms, run }),
    storage: () => ({ getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v) }),
  });
  /** A worker for `build` takes over the page. */
  const takeOver = (build: string) => {
    current = { build };
    updates.controllerChanged();
  };
  /** The worker already in control claims the page again. */
  const claimAgain = () => updates.controllerChanged();
  /** Moves the clock to `at` and runs the timers due by then. */
  const advanceTo = (at: number) => {
    clock.now = at;
    for (const t of timers.filter((t) => t.at <= at)) t.run();
  };
  return { updates, calls, clock, storage, takeOver, claimAgain, advanceTo, controller: () => current };
};

test("the first install's claim does not reload the page", () => {
  const { updates, calls, takeOver } = page({ controller: null });
  updates.show("week");
  takeOver("a");
  expect(calls.reloads).toBe(0);
});

test("a new worker taking over a controlled page reloads it once", () => {
  const { updates, calls, takeOver } = page();
  updates.show("week");
  takeOver("b");
  expect(calls.reloads).toBe(1);
  takeOver("c");
  expect(calls.reloads).toBe(1);
});

test("after the first install, a later new worker reloads the page", () => {
  const { updates, calls, takeOver } = page({ controller: null });
  updates.show("week");
  takeOver("a");
  takeOver("b");
  expect(calls.reloads).toBe(1);
});

test("the worker claiming the page again after a reload never reloads it again", () => {
  const first = page();
  first.updates.show("week");
  first.takeOver("b");
  expect(first.calls.reloads).toBe(1);

  const next = page({ controller: first.controller(), storage: first.storage, at: first.clock.now + 2_000 });
  next.updates.show("week");
  next.claimAgain();
  next.clock.now += RELOAD_AT_MOST_EVERY_MS;
  next.updates.check();
  next.updates.show("progress");
  next.updates.show("week");
  expect(next.calls.reloads).toBe(0);
});

test("a newer worker within a minute of a reload waits out the minute, then reloads on This Week by itself", () => {
  const first = page();
  first.updates.show("week");
  first.takeOver("b");

  const next = page({ controller: first.controller(), storage: first.storage, at: first.clock.now + 2_000 });
  next.updates.show("week");
  next.takeOver("c");
  expect(next.calls.reloads).toBe(0);
  next.updates.check();
  expect(next.calls.reloads).toBe(0);
  next.advanceTo(first.clock.now + RELOAD_AT_MOST_EVERY_MS - 1);
  expect(next.calls.reloads).toBe(0);
  next.advanceTo(first.clock.now + RELOAD_AT_MOST_EVERY_MS);
  expect(next.calls.reloads).toBe(1);
});

test("checks for a new worker at most once a minute", () => {
  const { updates, calls, clock } = page();
  updates.check();
  expect(calls.updates).toBe(1);
  clock.now += CHECK_EVERY_MS - 1;
  updates.check();
  expect(calls.updates).toBe(1);
  clock.now += 1;
  updates.check();
  expect(calls.updates).toBe(2);
});

test("mid-workout a new worker waits, and reloads once back on This Week", () => {
  const { updates, calls, takeOver } = page();
  updates.show("active");
  takeOver("b");
  expect(calls.reloads).toBe(0);
  updates.show("finished");
  expect(calls.reloads).toBe(0);
  updates.show("week");
  expect(calls.reloads).toBe(1);
  updates.show("progress");
  updates.show("week");
  expect(calls.reloads).toBe(1);
});

test("a waiting reload holds through Progress, the previews and another new worker until This Week", () => {
  const { updates, calls, takeOver } = page();
  updates.show("active");
  takeOver("b");
  // The add-past-session form holds it too: a reload would lose what the lifter has typed.
  for (const screen of ["progress", "session", "preview", "add"] as const) {
    updates.show(screen);
    takeOver(`b-${screen}`);
    expect(calls.reloads).toBe(0);
  }
  updates.show("week");
  expect(calls.reloads).toBe(1);
});

test.each<Screen>(["week", "progress", "preview", "session"])("on %s a new worker reloads at once", (screen) => {
  const { updates, calls, takeOver } = page();
  updates.show(screen);
  takeOver("b");
  expect(calls.reloads).toBe(1);
});

test.each<Screen>(["loading", "active", "finished", "sign-in", "setup", "failed", "add"])("on %s a new worker waits for This Week", (screen) => {
  const { updates, calls, takeOver } = page();
  updates.show(screen);
  takeOver("b");
  expect(calls.reloads).toBe(0);
});

test("without session storage the reload still runs", () => {
  let reloads = 0;
  let current: Worker = { build: "a" };
  const updates = autoUpdate({
    controller: () => current,
    now: () => 0,
    update: () => {},
    reload: () => void reloads++,
    later: () => {},
    storage: () => {
      throw new DOMException("blocked", "SecurityError");
    },
  });
  updates.show("week");
  current = { build: "b" };
  updates.controllerChanged();
  expect(reloads).toBe(1);
});
