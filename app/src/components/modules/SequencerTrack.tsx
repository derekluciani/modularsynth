import { useId, useState } from "react";
import {
  describeNote,
  isGatePercent,
  isLoopLength,
  isStepRate,
  oscillatorLabel,
  REST,
  type Step,
} from "../../audio/sequencerPattern";
import type { createSequencerTransport, TrackView } from "../../audio/sequencerTransport";
import { Button } from "../ui/button";
import { ParameterGroup, TrackParameter } from "./SequencerControls";
import { SequencerStepDialog } from "./SequencerStepDialog";

function StepButton({
  step,
  number,
  active,
  outsideLoop,
  onEdit,
}: {
  step: Step;
  number: number;
  active: boolean;
  outsideLoop: boolean;
  onEdit: () => void;
}) {
  const note = step.kind === "note" ? describeNote(step.pitch) : null;
  const label = note ? `${note.name}${note.octave}` : "Rest";
  return (
    <Button
      type="button"
      variant="outline"
      className="group relative h-[54px] min-w-0 items-end rounded-[6px] bg-zinc-950 p-0 pb-1 text-xs font-normal text-zinc-400 transition-colors hover:bg-zinc-800/20 disabled:border-zinc-900 disabled:bg-zinc-800/20 disabled:opacity-100"
      aria-label={`Step ${number}: ${outsideLoop ? "Outside loop" : label}`}
      aria-current={active && !outsideLoop ? "step" : undefined}
      aria-haspopup={outsideLoop ? undefined : "dialog"}
      disabled={outsideLoop}
      onClick={(event) => {
        // Preserve the dialog's native return focus in browsers that don't focus clicked buttons.
        event.currentTarget.focus({ preventScroll: true });
        onEdit();
      }}
    >
      {!outsideLoop && (
        <>
          <span
            aria-hidden="true"
            className="sequencer-key-light absolute top-1 left-1/2 h-1.5 w-4 -translate-x-1/2 rounded-xs bg-(--sequencer-playhead)/20 group-aria-[current=step]:bg-(--sequencer-playhead)"
          />
          {note && label}
        </>
      )}
    </Button>
  );
}

function TrackToggle({
  kind,
  pressed,
  onToggle,
}: {
  kind: "Solo" | "Mute";
  pressed: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      aria-pressed={pressed}
      aria-label={kind}
      className="h-[34px] w-[37px] bg-zinc-950 p-0 text-xs text-zinc-400 hover:bg-zinc-800/20 aria-pressed:bg-zinc-200 aria-pressed:font-semibold aria-pressed:text-zinc-900"
      onClick={onToggle}
    >
      {kind[0]}
    </Button>
  );
}

export function SequencerTrack({
  track,
  sequencer,
}: {
  track: TrackView;
  sequencer: ReturnType<typeof createSequencerTransport>;
}) {
  const { id, pattern, playhead, solo } = track;
  const titleId = useId();
  const [editing, setEditing] = useState<number | null>(null);
  const name = oscillatorLabel(id);
  return (
    <section aria-labelledby={titleId}>
      <h3 id={titleId} className="mb-3 text-xs leading-none text-zinc-400">
        {name}
      </h3>
      <div className="sequencer-steps mb-2.5" role="group" aria-label={`${name} steps`}>
        {pattern.steps.map((step, index) => (
          <StepButton
            key={index}
            step={step}
            number={index + 1}
            active={playhead === index}
            outsideLoop={index >= pattern.loopLength}
            onEdit={() => setEditing(index)}
          />
        ))}
      </div>
      <ParameterGroup label={`${name} settings`}>
        <TrackParameter
          label="Steps"
          value={String(pattern.loopLength)}
          onChange={(value) => {
            const loopLength = Number(value);
            if (isLoopLength(loopLength))
              sequencer.updatePattern(id, (current) => ({ ...current, loopLength }));
          }}
        />
        <TrackParameter
          label="Rate"
          value={pattern.rate}
          onChange={(rate) => {
            if (isStepRate(rate)) sequencer.updatePattern(id, (current) => ({ ...current, rate }));
          }}
        />
        <TrackParameter
          label="Gate"
          value={String(pattern.gateLength)}
          onChange={(value) => {
            const gateLength = Number(value);
            if (isGatePercent(gateLength))
              sequencer.updatePattern(id, (current) => ({ ...current, gateLength }));
          }}
        />
        <div className="flex gap-1.5">
          <TrackToggle kind="Solo" pressed={solo} onToggle={() => sequencer.toggleSolo(id)} />
          <TrackToggle
            kind="Mute"
            pressed={pattern.muted}
            onToggle={() =>
              sequencer.updatePattern(id, (current) => ({ ...current, muted: !current.muted }))
            }
          />
        </div>
      </ParameterGroup>
      {editing !== null && (
        <SequencerStepDialog
          title={`${name}, Step ${editing + 1}`}
          step={pattern.steps[editing] ?? REST}
          openedIndex={editing}
          loopLength={pattern.loopLength}
          onDismiss={() => setEditing(null)}
          onSave={({ step, destinations }) =>
            sequencer.updatePattern(id, (current) => ({
              ...current,
              steps: current.steps.map((previous, index) =>
                index < current.loopLength && destinations.includes(index) ? step : previous,
              ),
            }))
          }
        />
      )}
    </section>
  );
}
