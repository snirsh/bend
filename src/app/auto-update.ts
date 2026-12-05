export type Screen = "loading" | "failed" | "sign-in" | "setup" | "week" | "preview" | "progress" | "session" | "active" | "finished";

const RELOAD_NOW: ReadonlySet<Screen> = new Set(["week", "progress", "preview", "session"]);

export const CHECK_EVERY_MS = 60_000;
export const RELOAD_AT_MOST_EVERY_MS = 60_000;
const RELOADED_AT = "bend-auto-reload-at";

export type AutoUpdateDeps = {
  readonly controller: () => object | null;
  readonly now: () => number;
  readonly update: () => void;
  readonly reload: () => void;
  readonly storage: () => Pick<Storage, "getItem" | "setItem">;
};

export const autoUpdate = (deps: AutoUpdateDeps) => {
  let controller = deps.controller();
  let checkedAt = -Infinity;
  let screen: Screen = "loading";
  let state: "current" | "waiting" | "reloading" = "current";

  const reloadedRecently = () => {
    try {
      return deps.now() - Number(deps.storage().getItem(RELOADED_AT)) < RELOAD_AT_MOST_EVERY_MS;
    } catch {
      return false;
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
    if (state === "waiting" && screen === "week" && !reloadedRecently()) reload();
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
      if (RELOAD_NOW.has(screen) && !reloadedRecently()) reload();
      else state = "waiting";
    },
    show: (next: Screen) => {
      screen = next;
      reloadIfDue();
    },
  };
};
