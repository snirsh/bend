import { useRef, type ReactNode } from "react";
import type { PrescribedExercise } from "../../engine/types.ts";
import { resolveMoveVisual } from "../../moves/visuals.ts";
import { CueDialog } from "./Cues.tsx";

type Props = {
  readonly exercise: Pick<PrescribedExercise, "exerciseId" | "name">;
  readonly children: ReactNode;
};

export const MoveVisual = ({ exercise, children }: Props) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const { id, src, exact } = resolveMoveVisual(exercise.exerciseId);
  if (id === null)
    return (
      <span className="move-thumb" aria-hidden="true">
        {exercise.name.slice(0, 1)}
      </span>
    );

  const photo = exact ? exercise.name : id.replaceAll("-", " ");
  const title = `Cues & Form · ${exercise.name}`;
  return (
    <>
      <button
        className="move-thumb"
        type="button"
        aria-label={title}
        aria-haspopup="dialog"
        onClick={(event) => {
          event.currentTarget.focus();
          dialog.current?.showModal();
        }}
      >
        <img src={src} alt={photo} width={88} height={88} decoding="async" />
      </button>
      <CueDialog dialog={dialog} name={title}>
        <img className="move-photo" src={src} alt={photo} width={360} height={360} decoding="async" />
        {!exact && <p className="sheet-sub">Related exercise shown: {photo}</p>}
        {children}
      </CueDialog>
    </>
  );
};
