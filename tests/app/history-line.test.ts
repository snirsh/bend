import { describe, expect, test } from "bun:test";
import { historyLine, type SheetLine } from "../../src/app/history-line.ts";
import type { Auth } from "../../src/app/server.ts";
import type { SyncStatus } from "../../src/app/sync.ts";

const signedIn: Auth = { kind: "signed-in" };
const ok = (complete: boolean): SyncStatus => ({ kind: "ok", complete });
const read: SheetLine = { state: "loaded", truncated: false };
const sheet = (state: SheetLine["state"], truncated = false): SheetLine => ({ state, truncated });

describe("historyLine", () => {
  test("a read that reached the server's last session says the empty history is up to date", () => {
    expect(historyLine(signedIn, ok(true), 0, 0, read)).toEqual({ text: "No sessions yet. Your history is up to date." });
  });

  test("a read held for a session dated ahead never says up to date", () => {
    expect(historyLine(signedIn, ok(false), 0, 0, read)).toEqual({ text: "No sessions yet." });
    expect(historyLine(signedIn, ok(false), 3, 0, read)).toEqual({ text: "3 sessions" });
  });

  test("spreadsheet history still loading, that could not load, or cut short is said apart, with Retry when it failed", () => {
    expect(historyLine(signedIn, ok(true), 3, 0, sheet("loading"))).toEqual({ text: "3 sessions. Loading spreadsheet history…" });
    expect(historyLine(signedIn, ok(true), 3, 1, sheet("failed"))).toEqual({
      text: "3 sessions · 1 from your spreadsheet. Spreadsheet history couldn’t load.",
      action: "retry",
    });
    expect(historyLine(signedIn, ok(true), 0, 0, sheet("failed"))).toEqual({ text: "No sessions yet. Spreadsheet history couldn’t load.", action: "retry" });
    expect(historyLine(signedIn, ok(true), 0, 0, sheet("idle"))).toEqual({ text: "No sessions yet. Loading spreadsheet history…" });
    expect(historyLine(signedIn, ok(true), 4, 3, sheet("unsaved"))).toEqual({
      text: "4 sessions · 3 from your spreadsheet. Spreadsheet history couldn’t be saved on this device.",
      action: "retry",
    });
    expect(historyLine(signedIn, ok(true), 600, 500, sheet("loaded", true))).toEqual({
      text: "600 sessions · 500 from your spreadsheet. Some spreadsheet sessions didn’t fit.",
    });
  });

  test("a loaded history counts its sessions and how many came from the spreadsheet", () => {
    expect(historyLine(signedIn, ok(true), 19, 18, read)).toEqual({ text: "19 sessions · 18 from your spreadsheet" });
    expect(historyLine(signedIn, ok(true), 1, 0, read)).toEqual({ text: "1 session" });
  });

  test.each<[string, Auth, SyncStatus, ReturnType<typeof historyLine>]>([
    ["checking", { kind: "checking" }, { kind: "idle" }, { text: "Loading your history…" }],
    ["signed in, before any read", signedIn, { kind: "idle" }, { text: "Loading your history…" }],
    ["signed in, loading", signedIn, { kind: "loading" }, { text: "Loading your history…" }],
    ["signed in, after a 401 while a new sign-in reads", signedIn, { kind: "signed-out" }, { text: "Loading your history…" }],
    ["failed", signedIn, { kind: "failed" }, { text: "Couldn’t load your history.", action: "retry" }],
    ["offline", signedIn, { kind: "offline" }, { text: "Offline. Showing what’s on this device." }],
    ["signed out", { kind: "signed-out", registered: true }, ok(true), { text: "Signed out. Sign in to load your history.", action: "sign-in" }],
    ["local, with no server", { kind: "local" }, { kind: "idle" }, { text: "0 sessions on this device" }],
  ])("%s", (_, auth, status, line) => {
    expect(historyLine(auth, status, 0, 0, read)).toEqual(line);
  });
});
