import type { CalendarDate } from "../../engine/types.ts";

// Fixed English names rather than the device locale, so dates read the same everywhere.
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export const month = (date: CalendarDate): string => MONTHS[Number(date.slice(5, 7)) - 1]!;
export const dayOfMonth = (date: CalendarDate): number => Number(date.slice(8, 10));

/** "Jan 4". */
export const shortDate = (date: CalendarDate): string => `${month(date)} ${dayOfMonth(date)}`;

/** "Jan 4" in `today`'s year, "Dec 29, 2025" in any other. */
export const dayIn = (date: CalendarDate, today: CalendarDate): string =>
  date.slice(0, 4) === today.slice(0, 4) ? shortDate(date) : `${shortDate(date)}, ${date.slice(0, 4)}`;

/** "1 set", "9 sets". */
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "Jan 6": the local day of an ISO timestamp, such as when a note was written. */
export const localDay = (iso: string): string => {
  const d = new Date(iso);
  return `${MONTHS[d.getMonth()]!} ${d.getDate()}`;
};

/** A weight or other measure with at most two decimals and no trailing zeros. */
export const kg = (n: number): string => String(Math.round(n * 100) / 100);
