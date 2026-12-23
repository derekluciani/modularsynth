import { Lock } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  describeNote,
  makeNote,
  NOTE_NAMES,
  OCTAVES,
  REST,
  STEP_COUNT,
  type NoteName,
  type Pattern,
  type Step,
} from "../../audio/sequencerPattern";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

type LoopLength = Pattern["loopLength"];

const keyLabels: Record<NoteName, string> = {
  C: "C",
  "C♯": "C#/Db",
  D: "D",
  "D♯": "D#/Eb",
  E: "E",
  F: "F",
  "F♯": "F#/Gb",
  G: "G",
  "G♯": "G#/Ab",
  A: "A",
  "A♯": "A#/Bb",
  B: "B",
};
type Draft = { kind: "rest" } | { kind: "note"; name: NoteName; octave: number | null };

function NoteKey({
  selected,
  label,
  accidental,
  onSelect,
}: {
  selected: boolean;
  label: string;
  accidental?: boolean;
  onSelect: () => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "min-w-[52px] items-end rounded-[6px] bg-zinc-950 p-0 pb-2 text-xs text-zinc-400 hover:bg-zinc-800/20 aria-pressed:bg-zinc-200 aria-pressed:font-semibold aria-pressed:text-zinc-900",
        accidental ? "h-[90px]" : "h-[122px]",
      )}
    >
      {label}
    </Button>
  );
}

function OctaveControls({
  octave,
  onSelect,
}: {
  octave: number | null;
  onSelect: (octave: number) => void;
}) {
  const group = useId();
  return (
    <fieldset className="mt-[23px] min-w-0">
      <legend className="mb-2 text-xs leading-none text-zinc-400/75">Select octave</legend>
      <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
        {OCTAVES.map((option) => (
          <label key={option} className="relative">
            <input
              className="peer sr-only"
              type="radio"
              name={group}
              value={option}
              checked={octave === option}
              onChange={() => onSelect(option)}
              required
            />
            <Button
              asChild
              variant="outline"
              size="sm"
              className="flex h-[34px] justify-start rounded-[6px] bg-zinc-950 text-xs text-zinc-400 transition-none peer-not-checked:hover:bg-zinc-800/20 peer-checked:bg-zinc-200 peer-checked:font-semibold peer-checked:text-zinc-900 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-solid peer-focus-visible:outline-zinc-300"
            >
              <span>{option}</span>
            </Button>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function StepDestinations({
  openedIndex,
  loopLength,
  additionalSteps,
  onToggle,
}: {
  openedIndex: number;
  loopLength: LoopLength;
  additionalSteps: ReadonlySet<number>;
  onToggle: (index: number) => void;
}) {
  const groupId = useId();
  return (
    <fieldset className="mt-[23px] min-w-0">
      <legend className="mb-3 text-xs leading-none text-zinc-400">Apply to steps</legend>
      <div className="flex flex-wrap gap-2">
        {Array.from({ length: STEP_COUNT }, (_, index) => {
          const locked = index === openedIndex;
          const outsideLoop = index >= loopLength;
          const id = `${groupId}-${index}`;
          return (
            <label key={index} htmlFor={id} className="relative">
              <input
                id={id}
                className="peer sr-only"
                type="checkbox"
                name="destination"
                value={index}
                checked={locked || (!outsideLoop && additionalSteps.has(index))}
                disabled={locked || outsideLoop}
                aria-description={locked ? "The opened step is always included." : undefined}
                onKeyDown={(event) => {
                  // Enter on a checkbox can implicitly activate the form's Save button.
                  if (event.key === "Enter") event.preventDefault();
                }}
                onChange={() => onToggle(index)}
              />
              <span
                className={cn(
                  "flex min-h-8 min-w-[35px] items-center justify-center gap-0.5 rounded-md border border-zinc-800 bg-zinc-950 text-xs text-zinc-400 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-solid peer-focus-visible:outline-zinc-300 pointer-coarse:min-h-12 pointer-coarse:min-w-12",
                  locked
                    ? "cursor-not-allowed border-zinc-400 bg-zinc-700 font-semibold text-zinc-100"
                    : outsideLoop
                      ? "cursor-not-allowed bg-zinc-800/20 opacity-50"
                      : "cursor-pointer peer-not-checked:hover:bg-zinc-800/20 peer-checked:border-zinc-200 peer-checked:bg-zinc-200 peer-checked:font-semibold peer-checked:text-zinc-900 peer-checked:underline",
                )}
              >
                {locked && <Lock aria-hidden="true" className="size-2.5" />}
                <span className="sr-only">Step </span>
                {index + 1}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function SequencerStepDialog({
  title,
  step,
  openedIndex,
  loopLength,
  onSave,
  onDismiss,
}: {
  title: string;
  step: Step;
  openedIndex: number;
  loopLength: LoopLength;
  onSave: (edit: { step: Step; destinations: readonly number[] }) => void;
  onDismiss: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [additionalSteps, setAdditionalSteps] = useState<ReadonlySet<number>>(() => new Set());

  function toggleDestination(index: number) {
    setAdditionalSteps((previous) => {
      const next = new Set(previous);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  }

  const [draft, setDraft] = useState<Draft>(() =>
    step.kind === "rest" ? { kind: "rest" } : { kind: "note", ...describeNote(step.pitch) },
  );
  const selection =
    draft.kind === "rest"
      ? REST
      : draft.octave === null
        ? null
        : makeNote({ name: draft.name, octave: draft.octave });
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    dialog.querySelector('button[aria-pressed="true"]')?.setAttribute("autofocus", "");
    dialog.showModal();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      closedby="any"
      className="sequencer-step-dialog m-auto max-h-[calc(100%_-_2rem)] w-[calc(100%_-_2rem)] max-w-[778px] overflow-auto rounded-[12px] border border-zinc-800 bg-black p-4 text-zinc-100 sm:p-8"
      onClose={({ currentTarget }) => {
        if (currentTarget.returnValue === "save" && selection) {
          onSave({
            step: selection,
            destinations: [openedIndex, ...additionalSteps].filter((index) => index < loopLength),
          });
        }
        currentTarget.returnValue = "";
        onDismiss();
      }}
    >
      <h1 className="sr-only" id={titleId}>
        {title}
      </h1>
      <form
        method="dialog"
        onSubmit={(event) => {
          if (!selection) event.preventDefault();
        }}
      >
        <fieldset className="min-w-0">
          <legend className="mb-2 text-xs leading-none text-zinc-400/75">
            Select note or rest
          </legend>
          <div className="sequencer-note-keys grid grid-cols-[repeat(13,minmax(52px,1fr))] items-start gap-0.5 overflow-x-auto">
            <NoteKey
              label="REST"
              selected={draft.kind === "rest"}
              onSelect={() => setDraft({ kind: "rest" })}
            />
            {NOTE_NAMES.map((name) => (
              <NoteKey
                key={name}
                label={keyLabels[name]}
                accidental={name.includes("♯")}
                selected={draft.kind === "note" && draft.name === name}
                onSelect={() =>
                  setDraft((previous) => ({
                    kind: "note",
                    name,
                    octave: previous.kind === "note" ? previous.octave : null,
                  }))
                }
              />
            ))}
          </div>
        </fieldset>
        {draft.kind === "note" && (
          <OctaveControls
            octave={draft.octave}
            onSelect={(octave) => setDraft({ ...draft, octave })}
          />
        )}
        <StepDestinations
          openedIndex={openedIndex}
          loopLength={loopLength}
          additionalSteps={additionalSteps}
          onToggle={toggleDestination}
        />
        <Button
          type="submit"
          value="save"
          variant="outline"
          size="sm"
          disabled={!selection}
          className="mt-[31px] w-full rounded-md bg-zinc-900 text-zinc-100 hover:bg-zinc-800"
        >
          Save
        </Button>
      </form>
    </dialog>
  );
}
