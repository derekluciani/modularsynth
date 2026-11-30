import { useEffect, useState, useSyncExternalStore } from "react";
import {
  describeNote,
  isBpm,
  isGatePercent,
  isLoopLength,
  isNoteName,
  isStepRate,
  makeNote,
  NOTE_NAMES,
  REST,
  STEP_COUNT,
  STEP_RATES,
  type Step,
  type StepRate,
} from "../../audio/sequencerPattern";
import type { createSequencerTransport } from "../../audio/sequencerTransport";
import { useAudioContext } from "../../context/AudioContext";
import { useMidiLearn } from "../../midi/MidiLearnContext";
import { registerSequencerActions } from "../../midi/sequencerActions";
import { Card, CardContent } from "../ui/card";
import "./Sequencer.css";

const rateLabels: Record<StepRate, string> = {
  quarter: "Quarter",
  eighth: "Eighth",
  sixteenth: "Sixteenth",
};
const stepNumbers = Array.from({ length: STEP_COUNT }, (_, index) => index + 1);
const octaves = [1, 2, 3, 4, 5, 6, 7];

function stepLabel(step: Step) {
  if (step.kind === "rest") return "Rest";
  const { name, octave } = describeNote(step.pitch);
  return `${name}${octave}`;
}

function SequencerCard({ sequencer }: { sequencer: ReturnType<typeof createSequencerTransport> }) {
  const { pattern, transport } = useSyncExternalStore(sequencer.subscribe, sequencer.getSnapshot);
  const [selected, setSelected] = useState(0);
  const [bpmDraft, setBpmDraft] = useState<string | null>(null);
  const step = pattern.steps[selected] ?? REST;
  const note = step.kind === "note" ? describeNote(step.pitch) : null;
  const playing = transport.kind === "playing";
  const updateStep = (next: Step) =>
    sequencer.setPattern({
      ...pattern,
      steps: pattern.steps.map((entry, index) => (index === selected ? next : entry)),
    });

  return (
    <Card role="region" aria-labelledby="sequencer-title" className="text-zinc-100 py-4">
      <CardContent className="sequencer space-y-4 px-3 sm:px-6">
        <div className="sequencer-toolbar">
          <div className="flex items-center gap-3">
            <h2 id="sequencer-title" className="text-base font-semibold">
              Sequencer
            </h2>
            <button
              type="button"
              className="sequencer-control min-w-16 bg-zinc-100 text-zinc-950 hover:bg-zinc-200"
              onClick={() => {
                if (playing) sequencer.stop();
                else void sequencer.playFromScreen();
              }}
            >
              {playing ? "Stop" : "Play"}
            </button>
          </div>
          <div className="sequencer-timing">
            <div className="sequencer-field">
              <label htmlFor="sequencer-bpm">BPM</label>
              <input
                id="sequencer-bpm"
                className="sequencer-control"
                type="number"
                min={30}
                max={300}
                step={1}
                required
                value={bpmDraft ?? pattern.bpm}
                onChange={({ currentTarget }) => {
                  setBpmDraft(currentTarget.value);
                  const bpm = currentTarget.valueAsNumber;
                  if (isBpm(bpm)) sequencer.setPattern({ ...pattern, bpm });
                }}
                onBlur={() => setBpmDraft(null)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
            </div>
            <div className="sequencer-field">
              <label htmlFor="sequencer-rate">Rate</label>
              <select
                id="sequencer-rate"
                className="sequencer-control"
                value={pattern.rate}
                onChange={({ currentTarget: { value } }) => {
                  if (isStepRate(value)) sequencer.setPattern({ ...pattern, rate: value });
                }}
              >
                {STEP_RATES.map((rate) => (
                  <option key={rate} value={rate}>
                    {rateLabels[rate]}
                  </option>
                ))}
              </select>
            </div>
            <div className="sequencer-field">
              <label htmlFor="sequencer-loop">Loop Length</label>
              <select
                id="sequencer-loop"
                className="sequencer-control"
                value={pattern.loopLength}
                onChange={({ currentTarget: { value } }) => {
                  const loopLength = Number(value);
                  if (isLoopLength(loopLength)) sequencer.setPattern({ ...pattern, loopLength });
                }}
              >
                {stepNumbers.map((length) => (
                  <option key={length} value={length}>
                    {length}
                  </option>
                ))}
              </select>
            </div>
            <div className="sequencer-field">
              <label htmlFor="sequencer-gate" className="flex justify-between gap-1">
                Gate Length <span aria-hidden="true">{pattern.gateLength}%</span>
              </label>
              <input
                id="sequencer-gate"
                className="sequencer-gate"
                type="range"
                min={10}
                max={100}
                step={1}
                value={pattern.gateLength}
                aria-valuetext={`${pattern.gateLength}%`}
                onChange={({ currentTarget: { valueAsNumber } }) => {
                  if (isGatePercent(valueAsNumber))
                    sequencer.setPattern({ ...pattern, gateLength: valueAsNumber });
                }}
              />
            </div>
          </div>
        </div>
        {transport.kind === "stopped" && transport.needsAudio && (
          <p role="status" className="text-sm text-zinc-300">
            Select Play on screen to enable audio.
          </p>
        )}
        <div className="sequencer-steps" role="group" aria-label="Sequencer steps">
          {pattern.steps.map((entry, index) => {
            const label = stepLabel(entry);
            return (
              <button
                key={stepNumbers[index]}
                type="button"
                className="sequencer-tile"
                aria-label={`Step ${index + 1}: ${label}`}
                aria-pressed={index === selected}
                aria-current={playing && transport.playhead === index ? "step" : undefined}
                data-outside-loop={index >= pattern.loopLength}
                onClick={() => setSelected(index)}
              >
                <span className="text-xs tabular-nums">{index + 1}</span>
                <span className="font-semibold">{label}</span>
              </button>
            );
          })}
        </div>
        <fieldset className="flex flex-wrap items-end gap-x-3 gap-y-2">
          <legend className="mb-2 text-sm font-semibold">Step {selected + 1}</legend>
          <div className="sequencer-field">
            <label htmlFor="sequencer-note">Note</label>
            <select
              id="sequencer-note"
              className="sequencer-control min-w-22"
              value={note?.name ?? "rest"}
              onChange={({ currentTarget: { value } }) => {
                if (value === "rest") updateStep(REST);
                else if (isNoteName(value))
                  updateStep(
                    makeNote({
                      name: value,
                      octave: Math.min(note?.octave ?? 4, value === "C" ? 7 : 6),
                    }),
                  );
              }}
            >
              <option value="rest">Rest</option>
              {NOTE_NAMES.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="sequencer-field">
            <label htmlFor="sequencer-octave">Octave</label>
            <select
              id="sequencer-octave"
              className="sequencer-control min-w-16"
              disabled={!note}
              value={note?.octave ?? ""}
              onChange={({ currentTarget: { value } }) => {
                if (note) updateStep(makeNote({ name: note.name, octave: Number(value) }));
              }}
            >
              {!note && <option value="">—</option>}
              {octaves
                .filter((octave) => octave < 7 || note?.name === "C")
                .map((octave) => (
                  <option key={octave} value={octave}>
                    {octave}
                  </option>
                ))}
            </select>
          </div>
          {selected >= pattern.loopLength && (
            <p className="self-center text-sm text-zinc-400">Outside loop</p>
          )}
        </fieldset>
        <p className="text-sm text-zinc-400">
          In the Patch Bay, connect Pitch to Sequence Pitch and Gate to Gate.
        </p>
      </CardContent>
    </Card>
  );
}

export function Sequencer() {
  const { sequencer } = useAudioContext();
  const model = useMidiLearn();
  useEffect(() => {
    if (sequencer) return registerSequencerActions({ model, sequencer });
  }, [model, sequencer]);
  return sequencer && <SequencerCard sequencer={sequencer} />;
}
