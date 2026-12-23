// Browser side of scripts/posters.ts: draws one move's key pose with the real projector.
import { movement } from "../src/app/loop/movement.ts";
import { mountLoop } from "../src/app/loop/render.ts";

declare global {
  interface Window {
    poster: (id: string, raw: unknown, size: number) => void;
  }
}

let previous: ReturnType<typeof mountLoop>;
window.poster = (id, raw, size) => {
  previous?.dispose();
  document.body.replaceChildren();
  const canvas = document.createElement("canvas");
  canvas.style.cssText = `display:block;width:${size}px;height:${size}px`;
  document.body.append(canvas);
  const clip = movement(id, raw);
  if (!clip) throw new Error(`Missing movement for ${id}`);
  previous = mountLoop(canvas, clip);
  if (!previous) throw new Error("Poster generation requires WebGL 2");
  previous.resize(size);
  previous.draw(clip.keyT);
};
