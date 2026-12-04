import type { LoggedSession } from "../engine/types.ts";
import { sessionKey } from "./backup.ts";

/** The local sessions the server has not acknowledged yet, in local order, each at most once. */
export const pendingSessions = (local: readonly LoggedSession[], syncedKeys: ReadonlySet<string>): readonly LoggedSession[] => {
  const seen = new Set(syncedKeys);
  return local.filter((session) => {
    const key = sessionKey(session);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};
