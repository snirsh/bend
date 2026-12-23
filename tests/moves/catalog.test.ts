import { expect, test } from "bun:test";
import { motions } from "../../src/moves/catalog.ts";
import { BODY, ELBOW_RANGE } from "../../src/moves/skeleton.ts";
import { catalog } from "../../src/plan/plan.ts";
import { dist } from "./loop.ts";

test("each catalog move has exactly one source of motion", () => {
  const files = Array.from(new Bun.Glob("*.json").scanSync("src/moves"), (name) => name.slice(0, -5));
  expect([...files, ...motions.keys()].sort()).toEqual(catalog.map((m) => m.id).sort());
});

for (const [id, motion] of motions) {
  test(`${id} moves through a continuous arc without stretching limbs or releasing the grip`, () => {
    const start = motion.sample(0);
    let previous = start;
    let travel = 0;
    for (let i = 0; i <= 100; i++) {
      const pose = motion.sample(i / 100);
      expect(pose.elbow).toBeLessThanOrEqual(ELBOW_RANGE[1]);
      for (const side of ["near", "far"] as const) {
        const l = pose[side];
        expect(dist(l.hip, l.knee)).toBeCloseTo(BODY.thigh, 6);
        expect(dist(l.knee, l.ankle)).toBeCloseTo(BODY.shin, 6);
        expect(dist(l.shoulder, l.elbow)).toBeCloseTo(BODY.upperArm, 6);
        expect(dist(l.elbow, l.wrist)).toBeCloseTo(BODY.forearm, 6);
        expect(dist(l.elbow, l.grip)).toBeCloseTo(BODY.forearm + BODY.hand * 0.45, 6);
        for (const joint of ["ankle", "knee", "elbow", "grip", "shoulder"] as const) {
          expect(dist(l[joint], previous[side][joint])).toBeLessThan(3);
          travel = Math.max(travel, dist(l[joint], start[side][joint]));
        }
      }
      previous = pose;
    }
    expect(travel).toBeGreaterThan(6);
  });
}

const at = (id: string, t: number) => motions.get(id)!.sample(t);
test("the hinge keeps the feet planted and the bar close, with only a soft bend at the knee", () => {
  const start = at("romanian-deadlift", 0),
    end = at("romanian-deadlift", 1);
  expect(end.pelvis[0]).toBeLessThan(start.pelvis[0] - 25);
  expect(end.near.grip[1]).toBeLessThan(end.near.knee[1]);
  for (let i = 0; i <= 20; i++) {
    const s = at("romanian-deadlift", i / 20);
    expect(dist(s.near.heel, start.near.heel)).toBeLessThan(0.01);
    expect(s.near.grip[0]).toBeLessThanOrEqual(15.01);
    expect(s.angles.shin - s.angles.thigh).toBeLessThan(20);
  }
});

test("isolation moves keep the pivot still", () => {
  for (const id of ["overhead-triceps", "cable-kickback", "ez-curl", "preacher-curls"]) {
    expect(at(id, 1).near.elbow).toEqual(at(id, 0).near.elbow);
    expect(at(id, 1).near.grip).not.toEqual(at(id, 0).near.grip);
  }
  for (const id of ["leg-curl", "leg-extensions"]) {
    expect(at(id, 1).near.knee).toEqual(at(id, 0).near.knee);
    expect(at(id, 1).near.ankle[1]).toBeGreaterThan(at(id, 0).near.ankle[1] + 30);
  }
});

test("the hip machine opens both legs, flies keep bent elbows and shrugs lift the shoulders", () => {
  const spread = (t: number) => {
    const s = at("hips-superset", t);
    return dist(s.near.knee, s.far.knee);
  };
  expect(spread(1) - spread(0)).toBeGreaterThan(50);
  for (const id of ["flies", "cable-flies"]) {
    expect(at(id, 1).elbow).toBeCloseTo(20);
    expect(at(id, 0).elbow).toBeCloseTo(20);
  }
  expect(at("shrugs", 1).near.shoulder[1] - at("shrugs", 0).near.shoulder[1]).toBeGreaterThan(5);
});
