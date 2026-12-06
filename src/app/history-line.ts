import type { Auth } from "./server.ts";
import type { SyncStatus } from "./sync.ts";
import type { SheetState } from "./spreadsheet.ts";
import { plural } from "./ui/format.ts";

/** What the line under the Progress title says, and the one action it offers, if any. */
export type HistoryLine = { readonly text: string; readonly action?: "sign-in" | "retry" };

const LOADING: HistoryLine = { text: "Loading your history…" };

/** Where the spreadsheet history stands, read apart from the app's: its state, and whether the server left some out. */
export type SheetLine = { readonly state: SheetState; readonly truncated: boolean };

/**
 * Where the history on this device stands: never a bare count of 0 without why. "Up to date" only after a read that reached
 * the server's last session, with the spreadsheet history read too; one that waits for a session dated ahead says only what
 * is here. The spreadsheet history is said apart, after the app's: loading, could not load (with Retry), or cut short.
 */
export const historyLine = (auth: Auth, status: SyncStatus, total: number, sheets: number, sheet: SheetLine): HistoryLine => {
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
      const then = (more: string) => `${count}${total > 0 ? "." : ""} ${more}`;
      if (sheet.state === "failed") return { text: then("Spreadsheet history couldn’t load."), action: "retry" };
      if (sheet.state === "unsaved") return { text: then("Spreadsheet history couldn’t be saved on this device."), action: "retry" };
      if (sheet.state === "loading" || sheet.state === "idle") return { text: then("Loading spreadsheet history…") };
      if (sheet.truncated) return { text: then("Some spreadsheet sessions didn’t fit.") };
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
