export const SEQUENCER_ID = "sequencer";
export const STEP_COUNT = 16;
export const RATE_DIVISORS = { quarter: 1, eighth: 2, sixteenth: 4 };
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
export type StepRate = keyof typeof RATE_DIVISORS;
type MidiNote = number & { readonly __brand: "MidiNote" };
type Bpm = number & { readonly __brand: "Bpm" };
type LoopLength = number & { readonly __brand: "LoopLength" };
type GatePercent = number & { readonly __brand: "GatePercent" };
export type Step = { kind: "rest" } | { kind: "note"; pitch: MidiNote };
export const REST: Step = { kind: "rest" };
export type Pattern = Readonly<{
  steps: readonly Step[];
  bpm: Bpm;
  rate: StepRate;
  loopLength: LoopLength;
  gateLength: GatePercent;
}>;

const integerIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && min <= value && value <= max;
export const isMidiNote = (value: unknown): value is MidiNote => integerIn(value, 24, 96);
export const isBpm = (value: unknown): value is Bpm => integerIn(value, 30, 300);
export const isLoopLength = (value: unknown): value is LoopLength =>
  integerIn(value, 1, STEP_COUNT);
export const isGatePercent = (value: unknown): value is GatePercent => integerIn(value, 10, 100);
export const isStepRate = (value: string): value is StepRate => Object.hasOwn(RATE_DIVISORS, value);
export const isNoteName = (value: string): value is NoteName => Object.hasOwn(NOTE_OFFSETS, value);
export const NOTE_NAMES = Object.keys(NOTE_OFFSETS).filter(isNoteName);
export const STEP_RATES = Object.keys(RATE_DIVISORS).filter(isStepRate);

export function makeNote({ name, octave }: { name: NoteName; octave: number }): Step {
  if (!integerIn(octave, 1, 7)) return REST;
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
  const bpm = "bpm" in input ? input.bpm : undefined;
  const rate = "rate" in input ? input.rate : undefined;
  const loopLength = "loopLength" in input ? input.loopLength : undefined;
  const gateLength = "gateLength" in input ? input.gateLength : undefined;
  const steps: readonly unknown[] =
    "steps" in input && Array.isArray(input.steps) ? input.steps : [];
  const defaultBpm = 120;
  const defaultGateLength = 75;
  // These constants are validated by the same predicates as user input.
  if (!isBpm(defaultBpm) || !isLoopLength(STEP_COUNT) || !isGatePercent(defaultGateLength)) {
    throw new Error("Invalid sequencer defaults");
  }
  return {
    bpm: isBpm(bpm) ? bpm : defaultBpm,
    rate: typeof rate === "string" && isStepRate(rate) ? rate : "sixteenth",
    loopLength: isLoopLength(loopLength) ? loopLength : STEP_COUNT,
    gateLength: isGatePercent(gateLength) ? gateLength : defaultGateLength,
    steps: Array.from({ length: STEP_COUNT }, (_, index) => parseStep(steps[index])),
  };
}

export const stepDuration = (pattern: Pattern) => 60 / pattern.bpm / RATE_DIVISORS[pattern.rate];
export const noteFrequency = (pitch: MidiNote) => 440 * 2 ** ((pitch - 69) / 12);
