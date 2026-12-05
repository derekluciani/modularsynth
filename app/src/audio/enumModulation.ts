export interface EnumOption<Value extends string> {
  value: Value;
  label: string;
}

export const SHAPE_OPTIONS = [
  { value: "sine", label: "Sine" },
  { value: "square", label: "Square" },
  { value: "sawtooth", label: "Sawtooth" },
  { value: "triangle", label: "Triangle" },
] satisfies readonly EnumOption<Exclude<OscillatorType, "custom">>[];

export const FILTER_TYPE_OPTIONS = [
  { value: "lowpass", label: "Lowpass" },
  { value: "bandpass", label: "Bandpass" },
  { value: "highpass", label: "Highpass" },
] satisfies readonly EnumOption<BiquadFilterType>[];

export function parseShape(value: unknown) {
  return SHAPE_OPTIONS.find((option) => option.value === value)?.value;
}

export function parseFilterType(value: unknown): BiquadFilterType | undefined {
  // Older imported patches can have Web Audio types outside the selectable bands.
  switch (value) {
    case "lowshelf":
    case "highshelf":
    case "peaking":
    case "notch":
    case "allpass":
      return value;
    default:
      return FILTER_TYPE_OPTIONS.find((option) => option.value === value)?.value;
  }
}

const HYSTERESIS = 0.02;

export function enumBand({
  level,
  bandCount,
  previous,
}: {
  level: number;
  bandCount: number;
  previous: number | undefined;
}) {
  if (!Number.isFinite(level)) return previous;
  const sample = Math.min(1, Math.max(-1, level));
  let band = 0;
  for (let i = 1; i < bandCount; i++) {
    const boundary = (2 * i - bandCount) / bandCount;
    if (previous === undefined && sample < boundary) break;
    if (previous !== undefined) {
      if (previous < i && sample < boundary + HYSTERESIS) break;
      if (previous >= i && sample <= boundary - HYSTERESIS) break;
    }
    band = i;
  }
  return band;
}

const CONTROL_INTERVAL_MS = 1000 / 30;

function subscribeToLevel(source: AudioNode, onLevel: (level: number) => void) {
  const context = source.context;
  const tap = context.createAnalyser();
  tap.fftSize = 128;
  const samples = new Float32Array(tap.fftSize);
  // AnalyserNode can monitor without an output. No path to the speakers is added.
  source.connect(tap);
  const attachedAt = context.currentTime;
  let active = true;
  const timer = setInterval(() => {
    // Don't interpret an analyser window that hasn't rendered yet as a zero signal.
    if (
      !active ||
      context.state !== "running" ||
      context.currentTime - attachedAt < (tap.fftSize + 128) / context.sampleRate
    )
      return;
    tap.getFloatTimeDomainData(samples);
    const level = samples.at(-1);
    if (level !== undefined) onLevel(level);
  }, CONTROL_INTERVAL_MS);
  return () => {
    active = false;
    clearInterval(timer);
    source.disconnect(tap);
  };
}

export interface EnumDestination {
  connect: (source: AudioNode) => () => void;
}

export type EnumControl<Value extends string> = ReturnType<typeof createEnumControl<Value>>;

export function createEnumControl<Value extends string>({
  initial,
  options,
  parse,
}: {
  initial: Value;
  options: readonly EnumOption<Value>[];
  parse: (value: unknown) => Value | undefined;
}) {
  let manual = initial;
  let snapshot = { value: initial, modulated: false };
  let apply: ((value: Value) => void) | undefined;
  const listeners = new Set<() => void>();

  function publish(value: Value, modulated: boolean) {
    if (snapshot.value === value && snapshot.modulated === modulated) return;
    if (snapshot.value !== value) apply?.(value);
    snapshot = { value, modulated };
    listeners.forEach((listener) => listener());
  }

  return {
    getManual: () => manual,
    setManual: (input: unknown) => {
      const value = parse(input);
      if (value === undefined) return;
      manual = value;
      if (!snapshot.modulated) publish(manual, false);
    },
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    bind: (applyToNode: (value: Value) => void) => {
      applyToNode(snapshot.value);
      apply = applyToNode;
      return () => {
        apply = undefined;
      };
    },
    connect: (source: AudioNode) => {
      let previous: number | undefined;
      const stop = subscribeToLevel(source, (level) => {
        const band = enumBand({ level, bandCount: options.length, previous });
        if (band === undefined || band === previous) return;
        previous = band;
        const option = options[band];
        if (option) publish(option.value, true);
      });
      publish(manual, true);
      return () => {
        try {
          stop();
        } finally {
          publish(manual, false);
        }
      };
    },
  };
}
