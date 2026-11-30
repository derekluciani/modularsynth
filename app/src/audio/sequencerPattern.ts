export const SEQUENCER_ID = "sequencer";
export const STEP_COUNT = 16;
export const OSCILLATOR_IDS = ["osc-1", "osc-2", "osc-3", "osc-4"] as const;
export type OscillatorId = (typeof OSCILLATOR_IDS)[number];
export const isOscillatorId = (value: string): value is OscillatorId =>
  OSCILLATOR_IDS.some((id) => id === value);
export const oscillatorLabel = (id: OscillatorId) => `Oscillator ${id.slice(4)}`;
export const RATE_BEATS = { whole: 4, half: 2, quarter: 1, eighth: 0.5, sixteenth: 0.25 };
export const GATE_PERCENTAGES = [10, 25, 50, 75, 90] as const;
export const OCTAVES = [1, 2, 3, 4, 5, 6] as const;
export const NOTE_OFFSETS = {
  C: 0,
  "C♯": 1,
  D: 2,
  "D♯": 3,
  E: 4,
  F: 5,
  "F♯": 6,
  G: 7,
  "G♯": 8,
  A: 9,
  "A♯": 10,
  B: 11,
};
export type NoteName = keyof typeof NOTE_OFFSETS;
export type StepRate = keyof typeof RATE_BEATS;
type MidiNote = number & { readonly __brand: "MidiNote" };
export type Bpm = number & { readonly __brand: "Bpm" };
type LoopLength = number & { readonly __brand: "LoopLength" };
type GatePercent = (typeof GATE_PERCENTAGES)[number];
export type Step = { kind: "rest" } | { kind: "note"; pitch: MidiNote };
export const REST: Step = { kind: "rest" };
export type Pattern = Readonly<{
  steps: readonly Step[];
  rate: StepRate;
  loopLength: LoopLength;
  gateLength: GatePercent;
  muted: boolean;
}>;

const integerIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && min <= value && value <= max;
export const isMidiNote = (value: unknown): value is MidiNote => integerIn(value, 24, 95);
export const isBpm = (value: unknown): value is Bpm => integerIn(value, 30, 300);
export const isLoopLength = (value: unknown): value is LoopLength =>
  integerIn(value, 1, STEP_COUNT);
export const isGatePercent = (value: unknown): value is GatePercent =>
  GATE_PERCENTAGES.some((gate) => gate === value);
export const isStepRate = (value: string): value is StepRate => Object.hasOwn(RATE_BEATS, value);
export const isNoteName = (value: string): value is NoteName => Object.hasOwn(NOTE_OFFSETS, value);
export const NOTE_NAMES = Object.keys(NOTE_OFFSETS).filter(isNoteName);
export const STEP_RATES = Object.keys(RATE_BEATS).filter(isStepRate);

export function makeNote({ name, octave }: { name: NoteName; octave: number }): Step {
  if (!OCTAVES.some((choice) => choice === octave)) return REST;
  const pitch = 12 * (octave + 1) + NOTE_OFFSETS[name];
  return isMidiNote(pitch) ? { kind: "note", pitch } : REST;
}

export function describeNote(pitch: MidiNote) {
  return { name: NOTE_NAMES[pitch % 12] ?? "C", octave: Math.floor(pitch / 12) - 1 };
}

function parseStep(value: unknown): Step {
  if (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    value.kind === "note" &&
    "pitch" in value &&
    isMidiNote(value.pitch)
  ) {
    return { kind: "note", pitch: value.pitch };
  }
  return REST;
}

// Patches are untrusted. Read exactly 16 steps and default invalid fields independently.
export function parsePattern(value: unknown): Pattern {
  const input = typeof value === "object" && value !== null ? value : {};
  const rate = "rate" in input ? input.rate : undefined;
  const loopLength = "loopLength" in input ? input.loopLength : undefined;
  const gateLength = "gateLength" in input ? input.gateLength : undefined;
  const steps: readonly unknown[] =
    "steps" in input && Array.isArray(input.steps) ? input.steps : [];
  if (!isLoopLength(STEP_COUNT)) throw new Error("Invalid sequencer step count");
  return {
    rate: typeof rate === "string" && isStepRate(rate) ? rate : "eighth",
    loopLength: isLoopLength(loopLength) ? loopLength : STEP_COUNT,
    gateLength: isGatePercent(gateLength) ? gateLength : 90,
    muted: "muted" in input && input.muted === true,
    steps: Array.from({ length: STEP_COUNT }, (_, index) => parseStep(steps[index])),
  };
}

export function parseBpm(value: unknown): Bpm {
  const defaultBpm = 120;
  if (!isBpm(defaultBpm)) throw new Error("Invalid sequencer BPM default");
  return isBpm(value) ? value : defaultBpm;
}
export function readSequencePatch(value: unknown) {
  if (typeof value !== "object" || value === null || !("version" in value) || value.version !== 2)
    return null;
  const rawTracks =
    "tracks" in value && typeof value.tracks === "object" && value.tracks !== null
      ? value.tracks
      : {};
  const tracks = new Map<OscillatorId, Pattern>();
  for (const [id, pattern] of Object.entries(rawTracks)) {
    if (isOscillatorId(id)) tracks.set(id, parsePattern(pattern));
  }
  return { bpm: parseBpm("bpm" in value ? value.bpm : undefined), tracks };
}

export const noteFrequency = (pitch: MidiNote) => 440 * 2 ** ((pitch - 69) / 12);
