import { movement } from "./movement.ts";
import { mountLoop } from "./render.ts";

/** What the slot shows: the loop moving, or a still at one of the move's labelled steps. */
export type LoopView = { readonly kind: "playing" } | { readonly kind: "still"; readonly step: number; readonly steps: number; readonly label: string };

export type Loop = {
  readonly pause: () => void;
  readonly resume: () => void;
  /** Draws the next (1) or previous (-1) step's key pose, wrapping round the loop. */
  readonly step: (by: 1 | -1) => void;
  readonly stop: () => void;
};

/** Whether the loop moves: the motion setting decides ("auto"), unless the lifter paused or pressed play. */
type Intent = "auto" | "paused" | "playing";

export const play = (stage: HTMLElement, raw: unknown, id: string, onView: (view: LoopView | null) => void): Loop | undefined => {
  const move = movement(id, raw);
  if (!move) return;
  const canvas = document.createElement("canvas");
  canvas.className = "loop-canvas";
  canvas.setAttribute("aria-hidden", "true");
  const loop = mountLoop(canvas, move);
  if (!loop) return;
  stage.append(canvas);
  const keyT = move.keyT;
  const stepTs = move.steps.map((s) => s.t);
  /** The step a loop time belongs to: the last one at or before it, wrapping round the loop. */
  const stepAt = (t: number) => {
    for (let i = stepTs.length - 1; i >= 0; i--) if (stepTs[i]! <= t) return i;
    return stepTs.length - 1;
  };

  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  let intent: Intent = "auto";
  let stopped = false;
  let onScreen = false;
  let frame = 0;
  // Loop time advances only while playing, so a pause resumes where it left off.
  let phase = keyT;
  let last = 0;
  let shown: number | "playing" | undefined;
  const resize = () => {
    if (stopped) return;
    const width = stage.clientWidth;
    if (width) {
      loop.resize(width);
      loop.draw(phase);
    }
  };
  const sizing = new ResizeObserver(resize);
  sizing.observe(stage);
  resize();

  const moving = () => intent === "playing" || (intent === "auto" && !reduce.matches);
  const emit = () => {
    const step = stepAt(phase);
    const key = moving() ? "playing" : step;
    if (key === shown) return;
    shown = key;
    onView(key === "playing" ? { kind: "playing" } : { kind: "still", step, steps: stepTs.length, label: move.steps[step]!.label });
  };
  // A visual phase cue in the expanded view. Only deliberate steps use the live region.
  let caption = -1;
  const tick = (now: number) => {
    if (stopped) return;
    if (last) phase = (phase + (now - last) / move.durationMs) % 1;
    last = now;
    const step = stepAt(phase);
    if (caption !== step) {
      caption = step;
      stage.dataset.phase = move.steps[step]!.label;
    }
    loop.draw(phase);
    frame = requestAnimationFrame(tick);
  };
  const update = () => {
    if (stopped) return;
    const run = moving() && onScreen && !document.hidden;
    if (run && !frame) {
      last = 0;
      frame = requestAnimationFrame(tick);
    } else if (!run && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    stage.dataset.loop = run ? "playing" : "paused";
    emit();
  };
  const motionSetting = () => {
    if (stopped) return;
    // A press of play was an answer to the old setting; a pause stands.
    if (intent === "playing") intent = "auto";
    if (reduce.matches && intent === "auto") loop.draw((phase = keyT));
    update();
  };
  const retheme = () => {
    if (stopped) return;
    loop.retheme();
    loop.draw(phase);
  };

  const seen = new IntersectionObserver(([entry]) => {
    if (stopped) return;
    onScreen = entry?.isIntersecting ?? false;
    update();
  });
  seen.observe(stage);
  document.addEventListener("visibilitychange", update);
  reduce.addEventListener("change", motionSetting);
  scheme.addEventListener("change", retheme);
  update();

  const lost = () => {
    if (stopped) return;
    controls.stop();
    onView(null);
  };
  canvas.addEventListener("webglcontextlost", lost);
  const controls: Loop = {
    pause: () => {
      if (stopped) return;
      intent = "paused";
      update();
    },
    resume: () => {
      if (stopped) return;
      intent = "playing";
      update();
    },
    step: (by) => {
      if (stopped) return;
      phase = stepTs[(stepAt(phase) + by + stepTs.length) % stepTs.length]!;
      loop.draw(phase);
      emit();
    },
    stop: () => {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(frame);
      seen.disconnect();
      document.removeEventListener("visibilitychange", update);
      reduce.removeEventListener("change", motionSetting);
      scheme.removeEventListener("change", retheme);
      sizing.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      loop.dispose();
      canvas.remove();
      delete stage.dataset.loop;
      delete stage.dataset.phase;
    },
  };
  return controls;
};
