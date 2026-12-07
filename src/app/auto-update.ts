export type Screen = "loading" | "failed" | "sign-in" | "setup" | "week" | "preview" | "progress" | "session" | "add" | "active" | "finished";

/** The screens between workouts, where a change can land at once: a new build reloads, a new plan applies. */
export const BETWEEN_WORKOUTS: ReadonlySet<Screen> = new Set(["week", "progress", "preview", "session"]);

export const CHECK_EVERY_MS = 60_000;
export const RELOAD_AT_MOST_EVERY_MS = 60_000;
const RELOADED_AT = "bend-auto-reload-at";

export type AutoUpdateDeps = {
  readonly controller: () => object | null;
  readonly now: () => number;
  readonly update: () => void;
  readonly reload: () => void;
  readonly later: (run: () => void, ms: number) => void;
  readonly storage: () => Pick<Storage, "getItem" | "setItem">;
};

export const autoUpdate = (deps: AutoUpdateDeps) => {
  let controller = deps.controller();
  let checkedAt = -Infinity;
  let screen: Screen = "loading";
  let state: "current" | "waiting" | "reloading" = "current";

  const msUntilReloadAllowed = () => {
    try {
      return Math.max(0, Number(deps.storage().getItem(RELOADED_AT)) + RELOAD_AT_MOST_EVERY_MS - deps.now());
    } catch {
      return 0;
    }
  };

  const reload = () => {
    state = "reloading";
    try {
      deps.storage().setItem(RELOADED_AT, String(deps.now()));
    } catch {}
    deps.reload();
  };

  const reloadIfDue = () => {
    if (state === "waiting" && screen === "week" && msUntilReloadAllowed() === 0) reload();
  };

  return {
    check: () => {
      reloadIfDue();
      const now = deps.now();
      if (now - checkedAt < CHECK_EVERY_MS) return;
      checkedAt = now;
      deps.update();
    },
    controllerChanged: () => {
      const previous = controller;
      controller = deps.controller();
      if (previous === null || controller === previous || state !== "current") return;
      const wait = msUntilReloadAllowed();
      if (BETWEEN_WORKOUTS.has(screen) && wait === 0) return reload();
      state = "waiting";
      if (wait > 0) deps.later(reloadIfDue, wait);
    },
    show: (next: Screen) => {
      screen = next;
      reloadIfDue();
    },
  };
};
