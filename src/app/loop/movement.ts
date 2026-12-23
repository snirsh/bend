import { motions } from "../../moves/catalog.ts";
import { poseAt, type Move } from "../../moves/sample.ts";
import { skeleton, type Skeleton } from "../../moves/skeleton.ts";
import { parseMove } from "../../moves/validate.ts";

export type Movement = {
  id: string;
  durationMs: number;
  keyT: number;
  steps: readonly { t: number; label: string }[];
  yaw: number;
  elevation: number;
  sample: (phase: number) => Skeleton;
  props: Move["props"];
};

export function movement(id: string, raw: unknown): Movement | undefined {
  if (raw !== undefined) {
    const m = parseMove(raw, id);
    return {
      id,
      durationMs: m.durationMs,
      keyT: m.keyframes[m.keyPose]!.t,
      steps: m.steps.map(({ keyframe, label }) => ({ t: m.keyframes[keyframe]!.t, label })),
      ...m.camera,
      props: m.props,
      sample: (t) => skeleton(poseAt(m, t)),
    };
  }
  const motion = motions.get(id);
  if (!motion) return;
  // Brief holds at both ends. The return takes slightly longer than the effort.
  const amount = (t: number) => Math.min(1, Math.max(0, Math.min((t - 0.05) / 0.38, (1 - t) / 0.47)));
  return {
    id,
    durationMs: 3600,
    keyT: 0.43,
    props: [],
    yaw: motion.yaw,
    elevation: motion.elevation,
    steps: [
      { t: 0, label: motion.labels[0] },
      { t: 0.24, label: motion.labels[1] },
      { t: 0.43, label: motion.labels[2] },
      { t: 0.72, label: "return" },
    ],
    sample(t) {
      const a = amount(t);
      return motion.sample(a * a * (3 - 2 * a));
    },
  };
}
