import { expect, test } from "bun:test";
import { finishShortcutUrl, startShortcutUrl } from "../../src/app/shortcuts.ts";

test.each(["A", "B", "C"] as const)("Bend Start encodes the name and JSON for session %s", (letter) => {
  expect(startShortcutUrl(letter)).toBe(`shortcuts://run-shortcut?name=Bend%20Start&input=text&text=%7B%22action%22%3A%22start%22%2C%22letter%22%3A%22${letter}%22%7D`);
});

const finishedAt = Date.parse("2026-01-05T10:00:00.000Z");

test.each<[string, string | undefined, number, string?]>([
  ["equal timestamps", "2026-01-05T10:00:00.000Z", 1],
  ["a short workout", "2026-01-05T09:59:45.000Z", 1],
  ["42.6 minutes", "2026-01-05T09:17:24.000Z", 43],
  ["a clock that moved back", "2026-01-05T10:01:00.000Z", 1, "2026-01-05T09:59:00.000Z"],
  ["a saved workout with no start time", undefined, 45, "2026-01-05T09:15:00.000Z"],
])("Bend Finish sends a complete workout for %s", (_, start, durationMinutes, expectedStart = start) => {
  const url = finishShortcutUrl({ letter: "B", finishedAt, sets: 9, ...(start && { startedAt: Date.parse(start) }) });
  const actual = JSON.parse(new URL(url).searchParams.get("text") ?? "null");
  expect(Date.parse(actual.startedAt)).toBeLessThanOrEqual(Date.parse(actual.endedAt));
  const payload = {
    action: "finish",
    letter: "B",
    workoutType: "Traditional Strength Training",
    startedAt: expectedStart,
    endedAt: "2026-01-05T10:00:00.000Z",
    durationMinutes,
    sets: 9,
  };
  expect(url).toBe(`shortcuts://run-shortcut?name=Bend%20Finish&input=text&text=${encodeURIComponent(JSON.stringify(payload))}`);
});
