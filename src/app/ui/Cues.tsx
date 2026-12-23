import { useId, useRef, useState, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import type { EquipmentKind, ExerciseId, RepRange } from "../../engine/types.ts";
import { LoopSlot } from "./LoopSlot.tsx";
import type { MovementCue } from "../cues.ts";

const EQUIPMENT: Record<EquipmentKind, string> = { barbell: "Barbell", smith: "Smith machine", dumbbell: "Dumbbells", cable: "Cable", machine: "Machine" };

const CueText = ({ cue, ...rest }: { readonly cue: MovementCue } & HTMLAttributes<HTMLDivElement>) => (
  <div className="cue-text" {...rest}>
    <h3 className="kicker">Setup</h3>
    <p>{cue.setup}</p>
    <h3 className="kicker">Key points</h3>
    <ul>
      {cue.points.map((point) => (
        <li key={point}>{point}</li>
      ))}
    </ul>
    <h3 className="kicker">Common mistake</h3>
    <p>{cue.mistake}</p>
  </div>
);

export const Cues = ({ cue, name, children }: { readonly cue: MovementCue; readonly name?: string; readonly children: ReactNode }) => {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <div className="cues">
      <div className="cues-bar">
        {children}
        <button
          className="cues-toggle"
          type="button"
          aria-expanded={open}
          aria-label={name === undefined ? undefined : `${name} cues`}
          aria-controls={panel}
          onClick={() => setOpen(!open)}
        >
          Cues
          <svg viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <path d="m2.5 3.75 2.5 2.5 2.5-2.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <CueText id={panel} hidden={!open} cue={cue} />
    </div>
  );
};

type DetailProps = {
  readonly move: ExerciseId | undefined;
  readonly onClose: () => void;
  readonly cue: MovementCue;
  readonly name: string;
  readonly equipment: EquipmentKind | undefined;
  readonly repRange: RepRange;
  readonly dialog: RefObject<HTMLDialogElement | null>;
};

export const CueDetail = ({ cue, name, equipment, repRange, dialog, move, onClose }: DetailProps) => {
  const title = useId();
  const pressedBackdrop = useRef(false);
  return (
    // No padding, so a press whose target is the dialog itself is on the backdrop. Both ends must be there: a text selection dragged out of the dialog also clicks it.
    <dialog
      className="sheet"
      ref={dialog}
      onClose={onClose}
      aria-labelledby={title}
      onPointerDown={(e) => (pressedBackdrop.current = e.target === e.currentTarget)}
      onClick={(e) => pressedBackdrop.current && e.target === e.currentTarget && e.currentTarget.close()}
    >
      <div className="sheet-body">
        <div className="sheet-head">
          <h2 id={title}>{name}</h2>
          <button className="icon-btn" type="button" aria-label="Close" onClick={() => dialog.current?.close()}>
            <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
              <path d="m4.5 4.5 9 9m0-9-9 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {move && <LoopSlot key={move} id={move} label={name} />}
        <dl>
          {equipment && (
            <>
              <dt>Equipment</dt>
              <dd>{EQUIPMENT[equipment]}</dd>
            </>
          )}
          <dt>Rep range</dt>
          <dd>
            {repRange.min}–{repRange.max}
          </dd>
        </dl>
        <CueText cue={cue} />
      </div>
    </dialog>
  );
};
