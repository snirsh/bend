import { BODY, STANDING, skeleton, type Limbs, type Pose, type Skeleton, type Vec3 } from "./skeleton.ts";

type Motion = {
  labels: readonly [string, string, string];
  yaw: number;
  elevation: number;
  sample: (amount: number) => Skeleton;
};

const rad = (angle: number) => (angle * Math.PI) / 180;
const sin = (angle: number) => Math.sin(rad(angle));
const cos = (angle: number) => Math.cos(rad(angle));
const shift = ([x, y, z]: Vec3, dx: number, dy: number, dz = 0): Vec3 => [x + dx, y + dy, z + dz];
const sitting = (trunk = 0): Pose => ({
  root: [0, 48],
  joints: { trunk, neck: 0, hip: 90 + trunk, knee: 90, ankle: 0 },
  grip: { at: [12, 42], halfWidth: 24, pole: [-1, 0, 0.3] },
});

// Build from the planted ankle up. Tilting the shin back lets the hips travel behind the heels.
function hinge(t: number): Pose {
  const thigh = 3 + 27 * t,
    shin = 2 - 14 * t,
    trunk = 3 + 64 * t;
  const x = BODY.shin * sin(shin) - BODY.thigh * sin(thigh);
  const y = 7 + BODY.shin * cos(shin) + BODY.thigh * cos(thigh);
  return { root: [x, y], joints: { trunk, neck: 0, hip: trunk + thigh, knee: thigh + shin, ankle: shin }, grip: STANDING.grip };
}

const palm = BODY.forearm + BODY.hand * 0.45;

// Angle from hanging down. The plane turns from straight ahead to the lifter's side.
function arm(l: Limbs, upper: Vec3, lower: Vec3): Limbs {
  const advance = (v: Vec3, d: Vec3, n: number) => shift(v, d[0] * n, d[1] * n, d[2] * n);
  const elbow = advance(l.shoulder, upper, BODY.upperArm);
  return { ...l, elbow, wrist: advance(elbow, lower, BODY.forearm), grip: advance(elbow, lower, palm) };
}
const direction = (a: number, plane = 0): Vec3 => [sin(a) * cos(plane), -cos(a), sin(a) * sin(plane)];
const bend = (l: Limbs, a: number, b: number, plane = 0) => arm(l, direction(a, plane), direction(b, plane));

function sides(pose: Pose, place: (l: Limbs, side: number) => Limbs): Skeleton {
  const s = skeleton(pose);
  const near = place(s.near, 1),
    far = place(s.far, -1);
  const a = near.shoulder,
    b = near.wrist;
  const span = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const c = (span ** 2 - BODY.upperArm ** 2 - BODY.forearm ** 2) / (2 * BODY.upperArm * BODY.forearm);
  return { ...s, near, far, elbow: (Math.acos(Math.min(1, Math.max(-1, c))) * 180) / Math.PI };
}

function hips(t: number) {
  return sides(sitting(), (l, side) => {
    const a = side * (2 + 42 * t);
    const knee = shift(l.hip, BODY.thigh * cos(a), 0, BODY.thigh * sin(a));
    const ankle = shift(knee, 0, -BODY.shin);
    const foot = (d: number) => shift(ankle, d * cos(a), 0, d * sin(a));
    return { ...l, knee, ankle, heel: foot(-BODY.heel), toe: foot(BODY.toe) };
  });
}

function calf(t: number) {
  const tilt = -14 + 46 * t;
  // Rotate the foot about the ball, keeping that contact point fixed on the block.
  const x = 16 - 16 * cos(tilt) + 7 * sin(tilt);
  const y = 12 + 16 * sin(tilt) + 7 * cos(tilt);
  return sides({ root: [x, y + 85], joints: { ...STANDING.joints, ankle: -tilt }, grip: STANDING.grip }, (l, side) => bend(l, 6, 10, side * 58));
}

function fly(t: number, flat: boolean) {
  const stride = 16;
  const legs = BODY.thigh + BODY.shin;
  const drop = legs - Math.sqrt(legs ** 2 - stride ** 2);
  const pose: Pose = flat
    ? { ...sitting(), root: [0, 52], joints: { trunk: -90, neck: 0, hip: -5, knee: 90, ankle: 5 } }
    : { ...STANDING, root: [0, STANDING.root[1] - drop] };
  return sides(pose, (l, side) => {
    // Both arcs keep a soft, constant elbow bend.
    const angle = (flat ? 76 : 85) - (flat ? 86 : 98) * t;
    const ray = (a: number): Vec3 => (flat ? [0, cos(a), side * sin(a)] : [cos(a), 0, side * sin(a)]);
    if (!flat) {
      const dx = -side * stride;
      const knee = shift(l.knee, (dx * BODY.thigh) / legs, (drop * BODY.thigh) / legs);
      const step = (p: Vec3) => shift(p, dx, drop);
      l = { ...l, knee, ankle: step(l.ankle), heel: step(l.heel), toe: step(l.toe) };
    }
    return arm(l, ray(angle + 10), ray(angle - 10));
  });
}

function row(t: number) {
  const thigh = 76,
    shin = 60;
  const height = 7 + 44 * cos(thigh) + 41 * cos(shin);
  return skeleton({
    root: [0, height],
    joints: { trunk: 0, neck: 0, hip: thigh, knee: thigh - shin, ankle: 0 },
    grip: { at: [62 - 46 * t, height + 42 - 10 * t], halfWidth: 9, pole: [-1, -1, 0.4] },
  });
}

export const motions: ReadonlyMap<string, Motion> = new Map<string, Motion>([
  [
    "leg-curl",
    {
      yaw: -27,
      elevation: 15,
      labels: ["long", "curl", "squeeze"],
      sample: (t) =>
        skeleton({
          root: [0, 62],
          joints: { trunk: 90, neck: 0, hip: 0, knee: 4 + 111 * t, ankle: -8 },
          grip: { at: [73, 25], halfWidth: 24, pole: [-1, -1, 0.2] },
        }),
    },
  ],
  [
    "romanian-deadlift",
    {
      yaw: -32,
      elevation: 10,
      labels: ["tall", "hinge", "stretch"],
      sample: (t) => {
        const pose = hinge(t);
        const a = (Math.asin((15 - 4 * t - pose.root[0] - BODY.torso * sin(pose.joints.trunk)) / (BODY.upperArm + palm)) * 180) / Math.PI;
        return sides(pose, (l) => bend(l, a, a));
      },
    },
  ],
  [
    "leg-extensions",
    {
      yaw: 34,
      elevation: 16,
      labels: ["bent", "extend", "straight"],
      sample: (t) => {
        const p = sitting(-6);
        return skeleton({ ...p, joints: { ...p.joints, knee: 90 - 87 * t } });
      },
    },
  ],
  ["hips-superset", { yaw: 69, elevation: 28, labels: ["closed", "press", "open"], sample: hips }],
  ["calf-raises", { yaw: -32, elevation: 7, labels: ["stretch", "rise", "tiptoe"], sample: calf }],
  [
    "shoulder-press",
    { yaw: 58, elevation: 10, labels: ["shoulder", "press", "overhead"], sample: (t) => sides(sitting(-8), (l, side) => bend(l, 72 + 105 * t, 183 + 2 * t, side * 75)) },
  ],
  ["flies", { yaw: 44, elevation: 28, labels: ["together", "open", "stretch"], sample: (t) => fly(1 - t, true) }],
  [
    "lat-raises",
    { yaw: 62, elevation: 13, labels: ["sides", "raise", "level"], sample: (t) => sides(STANDING, (l, side) => bend(l, 12 + 78 * t, 3 + 77 * t, side * 76)) },
  ],
  ["overhead-triceps", { yaw: -32, elevation: 10, labels: ["bent", "extend", "overhead"], sample: (t) => sides(STANDING, (l) => bend(l, 171, 294 - 120 * t)) }],
  [
    "cable-kickback",
    {
      yaw: 24,
      elevation: 12,
      labels: ["bent", "extend", "straight"],
      sample: (t) => sides(hinge(0.84), (l, side) => (side === 1 ? bend(l, -57, 33 - 88 * t) : bend(l, -4, -23))),
    },
  ],
  [
    "close-grip-lat-pulldown",
    {
      yaw: 35,
      elevation: 12,
      labels: ["reach", "pull", "chest"],
      sample: (t) =>
        skeleton({
          ...sitting(-12),
          grip: { at: [13 + 4 * t, 159 - 56 * t], halfWidth: 10, pole: [-1, -1, 0.42] },
        }),
    },
  ],
  ["close-grip-row", { yaw: 30, elevation: 16, labels: ["reach", "pull", "ribs"], sample: row }],
  ["cable-flies", { yaw: 52, elevation: 21, labels: ["open", "sweep", "together"], sample: (t) => fly(t, false) }],
  [
    "shrugs",
    {
      yaw: 49,
      elevation: 10,
      labels: ["relax", "lift", "hold"],
      sample: (t) => sides(STANDING, (l, side) => bend({ ...l, shoulder: shift(l.shoulder, 0, 8 * t) }, 7, 10, side * 68)),
    },
  ],
  ["ez-curl", { yaw: 47, elevation: 12, labels: ["long", "curl", "squeeze"], sample: (t) => sides(STANDING, (l) => bend(l, 5, 18 + 126 * t)) }],
  ["preacher-curls", { yaw: 32, elevation: 16, labels: ["long", "curl", "squeeze"], sample: (t) => sides(sitting(10), (l) => bend(l, 45, 52 + 112 * t)) }],
]);
