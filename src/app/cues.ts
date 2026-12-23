export type MovementCue = {
  readonly setup: string;
  readonly points: readonly [string, string] | readonly [string, string, string] | readonly [string, string, string, string];
  readonly mistake: string;
};

export const EXTRA_CUE_IDS = [
  "leg-press",
  "hip-thrust",
  "cable-fly",
  "cable-lateral-raise",
  "cable-triceps-pressdown",
  "incline-dumbbell-press",
  "machine-chest-press",
  "seated-cable-row",
] as const;

const HIP = "Reduce depth or range if you feel hip discomfort.";

const cableFly: MovementCue = {
  setup: "Set both pulleys at shoulder height. Stand between them with one foot in front of the other, a handle in each hand.",
  points: ["Keep a soft bend in your elbows.", "Bring your hands together in front of your chest in a wide arc.", "Let your arms open slowly until you feel a stretch."],
  mistake: "Bending and straightening your elbows so the fly becomes a press.",
};

export const movementCues: ReadonlyMap<string, MovementCue> = new Map<string, MovementCue>([
  [
    "leg-curl",
    {
      setup: "Line your knees up with the machine pivot. Set the pad just above your heels.",
      points: ["Keep your hips pressed into the pad.", "Curl your heels toward you in a smooth arc.", "Lower slowly until your legs are almost straight."],
      mistake: "Lifting your hips to swing the weight up.",
    },
  ],
  [
    "smith-squat",
    {
      setup: "Set the bar across your upper back. Place your feet shoulder width apart, slightly in front of the bar.",
      points: ["Brace your stomach before each rep.", "Sit down between your heels with your knees over your toes.", "Push through your whole foot to stand.", HIP],
      mistake: "Letting your knees cave inward on the way up.",
    },
  ],
  [
    "romanian-deadlift",
    {
      setup: "Stand tall holding the bar at your hips, feet hip width apart, knees slightly bent.",
      points: ["Push your hips back and keep the bar close to your legs.", "Keep your back flat and your chest up.", "Stand up by squeezing your hips forward.", HIP],
      mistake: "Rounding your lower back to reach the bar lower.",
    },
  ],
  [
    "leg-extensions",
    {
      setup: "Line your knees up with the machine pivot. Set the pad on the front of your lower shins.",
      points: ["Hold the handles and keep your hips on the seat.", "Straighten your legs fully and squeeze at the top.", "Lower with control."],
      mistake: "Kicking the weight up with momentum.",
    },
  ],
  [
    "hips-superset",
    {
      setup: "Sit tall with your back against the pad and the pads against your knees.",
      points: [
        "Press your knees apart or together, as the machine is set.",
        "Pause briefly at the end of the range.",
        "Return slowly without letting the weights touch.",
      ],
      mistake: "Rocking your upper body to move the weight.",
    },
  ],
  [
    "calf-raises",
    {
      setup: "Stand with the balls of your feet on the edge of the platform and your heels free.",
      points: ["Lower your heels for a full stretch.", "Rise as high as you can onto your toes.", "Pause at the top before lowering."],
      mistake: "Bouncing at the bottom instead of controlling the stretch.",
    },
  ],
  [
    "bench-press",
    {
      setup: "Lie with your eyes under the bar. Plant your feet and pull your shoulder blades together.",
      points: [
        "Grip the bar a little wider than your shoulders.",
        "Lower the bar to your lower chest with control.",
        "Press up and slightly back over your shoulders.",
        "Keep your feet and hips down.",
      ],
      mistake: "Bouncing the bar off your chest.",
    },
  ],
  [
    "shoulder-press",
    {
      setup: "Sit tall with your back against the bench. Hold the dumbbells at shoulder height, palms forward.",
      points: ["Brace your stomach and keep your ribs down.", "Press straight up until your arms are nearly straight.", "Lower back to shoulder height with control."],
      mistake: "Arching your lower back to push the weight up.",
    },
  ],
  [
    "flies",
    {
      setup: "Lie on a flat bench holding the dumbbells above your chest, palms facing each other.",
      points: [
        "Keep a soft bend in your elbows.",
        "Open your arms in a wide arc until you feel a stretch in your chest.",
        "Bring the dumbbells back together in the same arc.",
      ],
      mistake: "Bending your elbows more and turning the fly into a press.",
    },
  ],
  [
    "lat-raises",
    {
      setup: "Stand tall with a dumbbell in each hand at your sides.",
      points: ["Raise your arms out to the sides with a slight bend in the elbows.", "Stop at shoulder height.", "Lower slowly."],
      mistake: "Shrugging or swinging your body to lift the weight.",
    },
  ],
  [
    "overhead-triceps",
    {
      setup: "Face away from the cable with the rope behind your head and your elbows pointing up.",
      points: ["Keep your elbows close to your head.", "Straighten your arms fully overhead.", "Let your hands return behind your head with control."],
      mistake: "Letting your elbows flare out wide.",
    },
  ],
  [
    "cable-kickback",
    {
      setup: "Lean forward from the hips with a flat back. Hold the handle with your upper arm close to your side.",
      points: ["Keep your upper arm still.", "Straighten your elbow until your arm is in line with your body.", "Return slowly."],
      mistake: "Swinging your upper arm to move the weight.",
    },
  ],
  [
    "close-grip-lat-pulldown",
    {
      setup: "Sit with your thighs under the pads and take a close grip on the handle.",
      points: [
        "Lean back slightly and lift your chest.",
        "Pull the handle to your upper chest, leading with your elbows.",
        "Let your arms straighten fully on the way up.",
      ],
      mistake: "Leaning far back and swinging to pull the weight.",
    },
  ],
  [
    "chest-supported-row",
    {
      setup: "Set the seat so the pad sits against your chest and you can just reach the handles.",
      points: ["Keep your chest on the pad the whole set.", "Pull your elbows back past your body.", "Squeeze your shoulder blades together, then lower with control."],
      mistake: "Lifting your chest off the pad to heave the weight.",
    },
  ],
  [
    "close-grip-row",
    {
      setup: "Sit with your feet on the platform and your knees slightly bent, holding the close grip handle.",
      points: ["Sit tall with a flat back.", "Pull the handle to your lower ribs.", "Let your arms reach forward on the return without rounding your back."],
      mistake: "Rocking your body back and forth to move the weight.",
    },
  ],
  ["cable-flies", cableFly],
  ["cable-fly", cableFly],
  [
    "shrugs",
    {
      setup: "Stand tall with a dumbbell in each hand at your sides.",
      points: ["Lift your shoulders straight up toward your ears.", "Pause at the top.", "Lower slowly to a full stretch."],
      mistake: "Rolling your shoulders in circles.",
    },
  ],
  [
    "ez-curl",
    {
      setup: "Stand tall holding the EZ bar on the angled grips, arms straight.",
      points: ["Keep your elbows at your sides.", "Curl the bar up without leaning back.", "Lower slowly until your arms are straight."],
      mistake: "Swinging your hips to get the bar moving.",
    },
  ],
  [
    "preacher-curls",
    {
      setup: "Set the seat so your upper arms lie flat on the pad, with your armpits near its top edge.",
      points: ["Keep your upper arms on the pad.", "Curl up smoothly and squeeze at the top.", "Lower until your arms are almost straight."],
      mistake: "Lifting your elbows off the pad.",
    },
  ],
  [
    "leg-press",
    {
      setup: "Sit with your back and hips flat against the pad. Place your feet shoulder width apart in the middle of the platform.",
      points: [
        "Lower the platform with control, knees over your toes.",
        "Keep your lower back on the pad.",
        "Press through your whole foot without locking your knees.",
        HIP,
      ],
      mistake: "Letting your hips lift off the seat at the bottom.",
    },
  ],
  [
    "hip-thrust",
    {
      setup: "Sit with your upper back against a bench and the bar over your hips. Plant your feet hip width apart.",
      points: ["Tuck your chin and keep your ribs down.", "Push through your heels to lift your hips.", "Squeeze at the top, then lower with control.", HIP],
      mistake: "Arching your lower back instead of moving from the hips.",
    },
  ],
  [
    "cable-lateral-raise",
    {
      setup: "Stand sideways to a low pulley. Hold the handle in the hand farther from the pulley.",
      points: ["Lead with your elbow as you raise your arm out to the side.", "Pause at shoulder height and lower slowly."],
      mistake: "Leaning away to swing the handle up.",
    },
  ],
  [
    "cable-triceps-pressdown",
    {
      setup: "Face a high pulley with your elbows bent and tucked against your sides.",
      points: ["Keep your upper arms still as you straighten your elbows.", "Let the handle rise slowly."],
      mistake: "Leaning over the handle to press it down.",
    },
  ],
  [
    "incline-dumbbell-press",
    {
      setup: "Lie back on an incline bench with your feet planted and a dumbbell beside each shoulder.",
      points: ["Press the dumbbells up over your upper chest.", "Keep your wrists over your elbows as you lower."],
      mistake: "Lifting your hips off the bench.",
    },
  ],
  [
    "machine-chest-press",
    {
      setup: "Adjust the seat so the handles line up with the middle of your chest. Rest your back against the pad.",
      points: ["Press the handles forward with straight wrists.", "Return slowly until your elbows are beside your body."],
      mistake: "Letting your shoulders roll forward as you press.",
    },
  ],
  [
    "seated-cable-row",
    {
      setup: "Sit tall with your feet braced and knees slightly bent. Reach for the handle with both hands.",
      points: ["Pull your elbows back toward your hips.", "Let your arms straighten slowly on the return."],
      mistake: "Rocking your torso to start the pull.",
    },
  ],
]);
