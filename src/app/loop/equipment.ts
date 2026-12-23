import type { Skeleton, Vec3 } from "../../moves/skeleton.ts";
import type { Movement } from "./movement.ts";
import type { Props3D } from "./render.ts";

export const offset = ([x, y, z]: Vec3, dx: number, dy: number, dz = 0): Vec3 => [x + dx, y + dy, z + dz];
export const between = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];

export function equipment(move: Movement, s: Skeleton, { rod, box, ball }: Props3D) {
  const { id } = move;
  const { near, far, pelvis, chest } = s;
  const [x, y] = pelvis;
  const [gx, gy] = near.grip;
  const across = (p: Vec3, half: number, r: number, finish: Parameters<typeof rod>[3] = "steel") => rod(offset(p, 0, 0, -half), offset(p, 0, 0, half), r, finish);
  const seat = (length: number, dx: number) => {
    box([x + dx, y - 14, 0], [length, 7, 34], "pad");
    for (const side of [1, -1]) {
      const post = x + dx + side * (length / 2 - 6);
      box([post, (y - 17) / 2, 0], [5, y - 17, 6]);
      box([post, 2, 0], [7, 4, 38]);
    }
  };
  const pulley = (p: Vec3, handle: Vec3) => {
    const [px, py, pz] = p;
    box([px, py / 2, pz], [6, py, 7]);
    box([px, py * 0.32, pz], [11, py * 0.44, 12], "pad");
    across(p, 5, 6, "frame");
    across(p, 5.5, 2.4, "lime");
    rod(p, handle, 0.85);
  };
  const bar = (ez = false) => {
    const width = ez ? 50 : 72;
    const center: Vec3 = [gx, gy, 0];
    if (!ez) across(center, width, 1.7);
    else across(offset(center, 0, -4), 9, 1.7);
    for (const side of [1, -1]) {
      const end = offset(center, 0, 0, side * width);
      if (ez) {
        const inner = offset(center, 0, -4, 9 * side),
          outer = offset(center, 0, 4, (2 * near.grip[2] - 9) * side);
        rod(inner, outer, 1.7);
        rod(outer, end, 1.7);
      }
      const plate = offset(end, 0, 0, -side * 10);
      across(plate, 4.5, ez ? 11 : 18, "pad");
      across(plate, 5, ez ? 7 : 13, "frame");
      across(plate, 5.6, 5, "lime");
      across(plate, 10, 2.8);
    }
  };
  for (const prop of move.props) {
    if (prop.kind === "box") box(prop.at, prop.size, prop.size[0] > 18 && prop.size[2] > 10 ? "pad" : "frame", prop.tilt);
    if (prop.kind === "smith") {
      for (const z of [-46, 46]) {
        box([prop.x, 88, z], [4, 176, 4]);
        box([prop.x, 2, z], [58, 4, 7], "pad");
        box([prop.x, gy, z], [7, 12, 7], "steel");
        box([prop.x, gy - 5, z], [7.5, 2, 7.5], "lime");
      }
    }
  }
  switch (id) {
    case "smith-squat":
    case "bench-press":
    case "romanian-deadlift":
      bar();
      break;
    case "ez-curl":
      bar(true);
      break;
    case "chest-supported-row":
      for (const { grip } of [near, far]) {
        const pivot: Vec3 = [27.3, 69, grip[2]];
        rod(pivot, grip, 2.9, "frame");
        across(pivot, 4, 5, "lime");
        rod(offset(grip, -5, 6), offset(grip, 5, -6), 2);
      }
      break;
    case "flies":
    case "lat-raises":
    case "shoulder-press":
    case "shrugs":
      if (id === "flies") seat(112, -43);
      if (id === "shoulder-press") {
        seat(39, 8);
        rod(offset(pelvis, -14, -14), offset(chest, -14, 4), 3);
        box(between(offset(pelvis, -13, 0), offset(chest, -13, 0), 0.5), [7, 65, 32], "pad", -s.angles.trunk);
      }
      for (const { grip } of [near, far]) {
        const point = (v: number) => (id === "shoulder-press" ? offset(grip, 0, 0, v) : offset(grip, v, 0));
        rod(point(-13), point(13), 1.7);
        for (const side of [1, -1]) {
          rod(point(side * 7), point(side * 13), 8.5, "pad");
          rod(point(side * 13), point(side * 14), 5.5, "lime");
        }
      }
      break;
    case "calf-raises":
      box([18, 6, 0], [15, 12, 54], "frame");
      box([18, 11.5, 0], [15, 1.5, 54], "lime");
      break;
    case "hips-superset":
    case "leg-extensions":
      seat(47, 9);
      box([x - 15, y + 14, 0], [7, 57, 34], "pad", -s.angles.trunk);
      for (const { knee, grip } of [near, far]) {
        rod(offset(grip, 0, -10), offset(grip, 0, 6), 2);
        rod(offset(grip, 0, -10), [grip[0], y - 14, 0], 2, "frame");
        if (id === "hips-superset") {
          const side = Math.sign(knee[2]);
          const pad = offset(knee, 0, 0, side * 10);
          rod(offset(pelvis, 4, -23), offset(pad, 0, -15), 2.8);
          box(pad, [16, 30, 6], "pad");
          box(offset(pad, 0, -13), [16, 2, 6.5], "lime");
        }
      }
      break;
    case "leg-curl":
      seat(110, 14);
      for (const { grip } of [near, far]) {
        rod(offset(grip, 0, -8), offset(grip, 0, 8), 2);
        rod(offset(grip, 0, 8), [x + 61, y - 14, Math.sign(grip[2]) * 14], 2, "frame");
      }
      break;
    case "close-grip-lat-pulldown":
    case "close-grip-row": {
      seat(38, 3);
      const high = id === "close-grip-lat-pulldown";
      if (high) {
        across([x + 26, y + 13, 0], 24, 6, "pad");
        box([x + 26, (y + 13) / 2, 0], [4, y + 13, 4]);
      } else {
        box([near.toe[0] + 4, near.ankle[1], 0], [6, 32, 46], "pad", 15);
      }
      const eye: Vec3 = [gx + (high ? 0 : 7), gy + (high ? 6 : 0), 0];
      pulley(high ? [x + 27, y + 137, 0] : [x + 103, y + 36, 0], eye);
      for (const { grip } of [near, far]) {
        rod(eye, grip, 1.7, "lime");
        rod(offset(grip, high ? -7 : 0, high ? 0 : -7), offset(grip, high ? 7 : 0, high ? 0 : 7), 2);
      }
      break;
    }
    case "overhead-triceps": {
      const knot: Vec3 = [gx - 10, gy - 9, 0];
      pulley([x - 56, 28, 0], knot);
      for (const { grip } of [near, far]) {
        rod(knot, grip, 1.8, "pad");
        ball(grip, 4, "lime");
      }
      break;
    }
    case "cable-kickback":
      pulley([x + 105, 16, near.grip[2]], near.grip);
      across(near.grip, 8, 1.9, "lime");
      break;
    case "cable-flies":
      for (const { grip } of [near, far]) {
        pulley([x - 27, chest[1], Math.sign(grip[2]) * 105], grip);
        rod(offset(grip, 0, -8), offset(grip, 0, 8), 1.7, "lime");
      }
      break;
    case "preacher-curls": {
      seat(39, 4);
      const { elbow, shoulder } = near;
      const pad = between(elbow, shoulder, 0.5);
      const tilt = (Math.atan2(elbow[1] - shoulder[1], elbow[0] - shoulder[0]) * 180) / Math.PI;
      box([pad[0] - 5, pad[1] - 8, 0], [43, 8, 53], "pad", tilt);
      box([pad[0], (pad[1] - 10) / 2, 0], [7, pad[1] - 10, 6]);
      for (const { grip, elbow } of [near, far]) {
        const pivot = offset(elbow, 0, 0, Math.sign(elbow[2]) * 9);
        rod(pivot, [gx, gy, pivot[2]], 2.6, "frame");
        across(pivot, 3, 4, "lime");
        across(grip, 11, 1.7);
      }
      break;
    }
  }
  if (id === "leg-curl" || id === "leg-extensions") {
    const { ankle, knee } = near;
    const pad = between(knee, ankle, 0.8);
    const dx = ankle[0] - knee[0],
      dy = ankle[1] - knee[1];
    const k = (id === "leg-curl" ? -11 : 11) / Math.hypot(dx, dy);
    const roller: Vec3 = [pad[0] - dy * k, pad[1] + dx * k, 0];
    across(roller, 23, 6.5, "pad");
    across(roller, 25, 4.8, "lime");
    rod([knee[0], knee[1], 25], offset(roller, 0, 0, 25), 2.5, "frame");
    rod([knee[0], knee[1], 25], [x + (id === "leg-curl" ? -35 : 30), y - 14, 14], 2.5, "frame");
    across([knee[0], knee[1], 25], 3, 4, "steel");
  }
}
