import type { Auth } from "./server.ts";
import type { SyncStatus } from "./sync.ts";
import { plural } from "./ui/format.ts";

/** What the line under the Progress title says, and the one action it offers, if any. */
export type HistoryLine = { readonly text: string; readonly action?: "sign-in" | "retry" };

const LOADING: HistoryLine = { text: "Loading your history…" };

/**
 * Where the history on this device stands: never a bare count of 0 without why. "Up to date" only after a read that reached
 * the server's last session and stored every spreadsheet session; one that waits for a session dated ahead says only what is
 * here. Spreadsheet sessions that are still loading or could not load are said apart from the app's history.
 */
export const historyLine = (auth: Auth, status: SyncStatus, total: number, sheets: number): HistoryLine => {
  switch (auth.kind) {
    case "checking":
      return LOADING;
    case "local":
      return { text: `${plural(total, "session")} on this device` };
    case "signed-out":
      return { text: "Signed out. Sign in to load your history.", action: "sign-in" };
  }
  switch (status.kind) {
    case "ok": {
      const count = total > 0 ? `${plural(total, "session")}${sheets > 0 ? ` · ${sheets} from your spreadsheet` : ""}` : "No sessions yet.";
      if (status.sheets === "failed") return { text: `${count}${total > 0 ? "." : ""} Spreadsheet history couldn’t load.`, action: "retry" };
      if (status.sheets === "loading") return { text: `${count}${total > 0 ? "." : ""} Loading spreadsheet history…` };
      return { text: total === 0 && status.complete ? "No sessions yet. Your history is up to date." : count };
    }
    case "failed":
      return { text: "Couldn’t load your history.", action: "retry" };
    case "offline":
      return { text: "Offline. Showing what’s on this device." };
    case "idle":
    case "loading":
    case "signed-out":
      return LOADING;
  }
};
