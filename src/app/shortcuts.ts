import type { SessionLetter } from "../engine/types.ts";

export const START_SHORTCUT = "Bend Start";
export const FINISH_SHORTCUT = "Bend Finish";

const shortcutUrl = (name: string, input: object) =>
  `shortcuts://run-shortcut?name=${encodeURIComponent(name)}&input=text&text=${encodeURIComponent(JSON.stringify(input))}`;

export const startShortcutUrl = (letter: SessionLetter): string => shortcutUrl(START_SHORTCUT, { action: "start", letter });

export const elapsedMinutes = (startedAt: number | undefined, finishedAt: number): number | null =>
  startedAt ? Math.max(1, Math.round((finishedAt - startedAt) / 60_000)) : null;

export const finishShortcutUrl = ({
  letter,
  startedAt,
  finishedAt,
  sets,
}: {
  letter: SessionLetter;
  startedAt?: number | undefined;
  finishedAt: number;
  sets: number;
}): string => {
  const durationMinutes = elapsedMinutes(startedAt, finishedAt) ?? 45;
  const start = startedAt !== undefined && startedAt <= finishedAt ? startedAt : finishedAt - durationMinutes * 60_000;
  return shortcutUrl(FINISH_SHORTCUT, {
    action: "finish",
    letter,
    workoutType: "Traditional Strength Training",
    startedAt: new Date(start).toISOString(),
    endedAt: new Date(finishedAt).toISOString(),
    durationMinutes,
    sets,
  });
};
