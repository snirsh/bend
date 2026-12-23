/** The duotone stills in public/moves, one `<id>.webp` each. */
export const MOVE_VISUAL_IDS = [
  "bench-press",
  "cable-fly",
  "cable-lateral-raise",
  "cable-triceps-pressdown",
  "calf-raises",
  "chest-supported-row",
  "close-grip-lat-pulldown",
  "ez-curl",
  "hip-thrust",
  "incline-dumbbell-press",
  "leg-curl",
  "leg-extensions",
  "leg-press",
  "machine-chest-press",
  "romanian-deadlift",
  "seated-cable-row",
  "shoulder-press",
  "smith-squat",
] as const;

export type MoveVisualId = (typeof MOVE_VISUAL_IDS)[number];

/** `exact` is true when the still shows this very move, false when it shows a stand-in. */
export type MoveVisual = { id: MoveVisualId; src: `/moves/${MoveVisualId}.webp`; exact: boolean } | { id: null; src: null; exact: false };

const STILLS: ReadonlySet<string> = new Set(MOVE_VISUAL_IDS);
const isStill = (slug: string): slug is MoveVisualId => STILLS.has(slug);

/** Plan moves with no still of their own, shown with the closest one. */
const ALIASES: ReadonlyMap<string, MoveVisualId> = new Map<string, MoveVisualId>([
  ["flies", "cable-fly"],
  ["cable-flies", "cable-fly"],
  ["lat-raises", "cable-lateral-raise"],
  ["overhead-triceps", "cable-triceps-pressdown"],
  ["cable-kickback", "cable-triceps-pressdown"],
  ["close-grip-row", "seated-cable-row"],
  ["shrugs", "seated-cable-row"],
  ["hips-superset", "hip-thrust"],
  ["preacher-curls", "ez-curl"],
]);

/** Custom moves, first match wins: each pattern is tried before the broader ones it overlaps. */
const PATTERNS: readonly (readonly [RegExp, MoveVisualId])[] = [
  [/\b(leg|hamstring)-curl/, "leg-curl"],
  [/\b(leg|quad)-ext/, "leg-extensions"],
  [/\bleg-press/, "leg-press"],
  [/\bcal(f|ves)\b/, "calf-raises"],
  [/\b(hip|hips|glute|glutes)\b/, "hip-thrust"],
  [/\b(rdl|deadlifts?)\b/, "romanian-deadlift"],
  [/\b(squats?|lunges?)\b/, "smith-squat"],
  [/\b(pulldowns?|pull-downs?|pull-ups?|pullups?|chin-ups?|chinups?)\b/, "close-grip-lat-pulldown"],
  [/\b(lateral|lat-raises?|side-raises?)\b/, "cable-lateral-raise"],
  [/\b(triceps?|pushdowns?|pressdowns?|skull-crushers?|kickbacks?)\b/, "cable-triceps-pressdown"],
  [/\bcurls?\b/, "ez-curl"],
  [/\b(fly|flys|flyes|flies|pec-deck|crossovers?)\b/, "cable-fly"],
  [/\b(chest-supported|seal-rows?|t-bar)\b/, "chest-supported-row"],
  [/\b(rows?|shrugs?|face-pulls?)\b/, "seated-cable-row"],
  [/\bincline\b/, "incline-dumbbell-press"],
  [/\b(shoulder|overhead|military|ohp|arnold)\b/, "shoulder-press"],
  [/\b(chest|machine)-press\b/, "machine-chest-press"],
  [/\b(bench|press|push-ups?|pushups?)\b/, "bench-press"],
];

const NONE: MoveVisual = { id: null, src: null, exact: false };
const visual = (id: MoveVisualId, exact: boolean): MoveVisual => ({ id, src: `/moves/${id}.webp`, exact });

/** The still for an exercise id or name: its own, a stand-in, or none. */
export const resolveMoveVisual = (id: string): MoveVisual => {
  const slug = id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  if (isStill(slug)) return visual(slug, true);
  const alias = ALIASES.get(slug) ?? PATTERNS.find(([pattern]) => pattern.test(slug))?.[1];
  return alias ? visual(alias, false) : NONE;
};
