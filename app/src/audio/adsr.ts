export const ADSR_ID = "adsr";
export const ADSR_NAME = "ADSR";
export const ADSR_GATE_IN = "gateIn";
export const ADSR_ENVELOPE_OUT = "envelopeOut";
export const AMP_ENVELOPE_IN = "envelopeIn";

// Times are in seconds; levels are normalized.
export const ADSR_CONTROLS = {
  attack: { label: "Attack", min: 0.001, max: 5, initial: 0.01 },
  decay: { label: "Decay", min: 0.001, max: 5, initial: 0.1 },
  sustain: { label: "Sustain", min: 0, max: 1, initial: 0.7 },
  release: { label: "Release", min: 0.001, max: 10, initial: 0.2 },
};

type Settings = Record<keyof typeof ADSR_CONTROLS, number>;
export function parseAdsrSettings(input: Record<string, unknown>): Settings {
  function read(key: keyof Settings) {
    const { min, max, initial } = ADSR_CONTROLS[key];
    const value = input[key];
    return typeof value === "number" && Number.isFinite(value)
      ? Math.max(min, Math.min(max, value))
      : initial;
  }
  return {
    attack: read("attack"),
    decay: read("decay"),
    sustain: read("sustain"),
    release: read("release"),
  };
}

export type GateWindow = { start: number; end: number };
export type EnvelopeGateIn = { planGates: (windows: readonly GateWindow[], now: number) => void };
export type EnvelopeOut = { connect: (destination: AudioParam) => () => void };

type Edge = { time: number; open: boolean };
type Point = { time: number; level: number };
// Retain the full phase curve even when the next planned edge cuts it short. A
// transport edit might remove that edge, so the original slope can then continue.
type Phase = {
  edge: Edge;
  curve: readonly [Point, ...Point[]];
};
const idle = (time: number): Phase => ({
  edge: { time, open: false },
  curve: [{ time, level: 0 }],
});

function levelAt(curve: Phase["curve"], time: number) {
  let previous = curve[0];
  for (const point of curve.slice(1)) {
    if (time < point.time) {
      return (
        previous.level +
        ((point.level - previous.level) * (time - previous.time)) / (point.time - previous.time)
      );
    }
    previous = point;
  }
  return previous.level;
}

function gateEdges(windows: readonly GateWindow[], now: number): Edge[] {
  const edges: Edge[] = [];
  for (const { start, end } of [...windows].sort((a, b) => a.start - b.start)) {
    if (end <= now || end <= start) continue;
    const last = edges.at(-1);
    // Treat equal audio times as one handoff, tolerating beat math roundoff.
    if (last && start <= last.time + 1e-9) last.time = Math.max(last.time, end);
    else edges.push({ time: Math.max(now, start), open: true }, { time: end, open: false });
  }
  return edges;
}

function anchor(param: AudioParam, point: Point) {
  const { time, level } = point;
  // Canceling only the ramp's future endpoint can briefly restore its start level.
  if (typeof param.cancelAndHoldAtTime === "function") {
    param.cancelAndHoldAtTime(time);
  } else {
    // Restore the truncated ramp endpoint when cancel-and-hold isn't available.
    param.cancelScheduledValues(time);
    param.linearRampToValueAtTime(level, time);
  }
  param.setValueAtTime(level, time);
}

export function createAdsrEnvelope(clock: Pick<BaseAudioContext, "currentTime">) {
  const outputs = new Set<AudioParam>();
  let settings = parseAdsrSettings({});
  let windows: readonly GateWindow[] = [];
  let manual = false;
  let base = idle(clock.currentTime);
  let planned: Phase[] = [];

  function schedule(param: AudioParam, now: number) {
    anchor(param, { time: now, level: levelAt(base.curve, now) });
    let phase = base;
    for (const next of [...planned, null]) {
      const end = next?.edge.time ?? Infinity;
      const points = phase.curve.filter(
        (point) => point.time > now && point.time > phase.edge.time,
      );
      for (const point of points) {
        if (point.time >= end) break;
        param.linearRampToValueAtTime(point.level, point.time);
      }
      if (!next) break;
      if (end > now && points.some((point) => point.time >= end)) {
        param.linearRampToValueAtTime(next.curve[0].level, end);
      } else if (end > now) {
        param.setValueAtTime(next.curve[0].level, end);
      }
      phase = next;
    }
  }

  function commitBefore(now: number) {
    // Same-clock edits can replace an edge without making a zero-length retrigger.
    while (planned[0] && planned[0].edge.time < now) {
      const phase = planned.shift();
      if (phase) base = phase;
    }
  }

  function replan(now: number, force = false) {
    commitBefore(now);
    const edges = manual ? [{ time: now, open: true }] : gateEdges(windows, now);
    if ((edges[0]?.time === now && edges[0].open) === base.edge.open) {
      if (edges[0]?.time === now) edges.shift();
    } else if (base.edge.open) {
      edges.unshift({ time: now, open: false });
    }
    if (
      !force &&
      edges.length === planned.length &&
      edges.every(
        ({ time, open }, index) =>
          time === planned[index].edge.time && open === planned[index].edge.open,
      )
    )
      return;

    let phase = base;
    planned = edges.map((edge) => {
      const { time, open } = edge;
      const start = { time, level: levelAt(phase.curve, time) };
      const attackEnd = time + settings.attack;
      phase = {
        edge,
        curve: open
          ? [
              start,
              { time: attackEnd, level: 1 },
              { time: attackEnd + settings.decay, level: settings.sustain },
            ]
          : [start, { time: time + settings.release, level: 0 }],
      };
      return phase;
    });
    for (const output of outputs) schedule(output, now);
  }

  function setSettings(next: Settings) {
    const now = clock.currentTime;
    commitBefore(now);
    if (base.edge.open && settings.sustain !== next.sustain) {
      const peak = base.curve.length === 3 ? base.curve[1] : undefined;
      const end = base.curve.at(-1);
      const start = { time: now, level: levelAt(base.curve, now) };
      const target = { time: Math.max(end?.time ?? now, now + 0.005), level: next.sustain };
      base = {
        ...base,
        curve: peak && peak.time > now ? [start, peak, target] : [start, target],
      };
    }
    settings = next;
    replan(now, true);
  }

  const gateIn: EnvelopeGateIn = {
    planGates(next, now) {
      windows = next;
      replan(now);
    },
  };
  // Envelope Out automates a dedicated destination multiplier, not an audio input
  // or an offset to the Amp gain knob.
  const envelopeOut: EnvelopeOut = {
    connect(param) {
      const now = clock.currentTime;
      commitBefore(now);
      schedule(param, now);
      outputs.add(param);
      return () => {
        if (!outputs.delete(param)) return;
        const time = clock.currentTime;
        commitBefore(time);
        const level = levelAt(base.curve, time);
        anchor(param, { time, level });
        param.linearRampToValueAtTime(1, time + 0.002);
      };
    },
  };

  return {
    gateIn,
    envelopeOut,
    setSettings,
    setManualGate(open: boolean) {
      manual = open;
      replan(clock.currentTime);
    },
    reset(next: Settings) {
      const now = clock.currentTime;
      settings = next;
      manual = false;
      windows = [];
      base = idle(now);
      planned = [];
      for (const output of outputs) schedule(output, now);
    },
  };
}

export function createAmpStages(context: BaseAudioContext, gain: number) {
  const input = context.createGain();
  const output = context.createGain();
  input.gain.value = gain;
  input.connect(output);
  return {
    input,
    output,
    envelopeInput: output.gain,
    dispose() {
      input.disconnect();
      output.disconnect();
    },
  };
}
