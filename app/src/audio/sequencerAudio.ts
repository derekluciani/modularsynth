import { SEQUENCER_ID } from "./sequencerPattern";
import { createSequencerTransport } from "./sequencerTransport";
import type { AudioModuleRegistryItem } from "./types";

export function createSequencerSignals(context: BaseAudioContext) {
  const pitch = context.createConstantSource();
  const knobMute = context.createConstantSource();
  const gate = context.createConstantSource();
  for (const source of [pitch, knobMute, gate]) {
    source.offset.value = 0;
    source.start();
  }

  // Smooth the clocked square gate at audio rate. Keep this after automation so that
  // cancel/replan can replace future edges without having to reconstruct partial ramps.
  const blend = -Math.expm1(-1 / (context.sampleRate * 0.00065));
  const gateSmoother = context.createIIRFilter([blend], [1, blend - 1]);
  gate.connect(gateSmoother);

  const automation = {
    now: () => context.currentTime,
    cancelFrom(time: number) {
      for (const source of [pitch, knobMute, gate]) source.offset.cancelScheduledValues(time);
    },
    pitch(frequency: number | null, time: number) {
      pitch.offset.setValueAtTime(frequency ?? 0, time);
      knobMute.offset.setValueAtTime(frequency === null ? 0 : -1, time);
    },
    gate(open: boolean, time: number) {
      gate.offset.setValueAtTime(open ? 1 : 0, time);
    },
  };
  const ports = { kind: "source", pitch, knobMute, gate: gateSmoother } satisfies NonNullable<
    AudioModuleRegistryItem["sequencePorts"]
  >;
  return {
    automation,
    ports,
    dispose() {
      for (const source of [pitch, knobMute, gate]) {
        source.stop();
        source.disconnect();
      }
      gateSmoother.disconnect();
    },
  };
}

export function createSequencerAudio(context: AudioContext) {
  const signals = createSequencerSignals(context);
  const transport = createSequencerTransport({
    ...signals.automation,
    isRunning: () => context.state === "running",
    resume: () => context.resume(),
  });
  const module: AudioModuleRegistryItem = {
    id: SEQUENCER_ID,
    type: "Sequencer",
    inputs: {},
    outputs: {},
    params: {},
    sequencePorts: signals.ports,
    getState: () => transport.getSnapshot().pattern,
    setState: transport.load,
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  function clearTimer() {
    clearInterval(timer);
    timer = undefined;
  }
  const unsubscribe = transport.subscribe(() => {
    if (transport.getSnapshot().transport.kind === "playing") {
      timer ??= setInterval(transport.tick, 15);
    } else {
      clearTimer();
    }
  });
  return {
    transport,
    module,
    dispose() {
      unsubscribe();
      clearTimer();
      transport.load(undefined);
      signals.dispose();
    },
  };
}

export function createOscillatorVoice({
  context,
  frequency,
  waveform,
  level,
}: {
  context: BaseAudioContext;
  frequency: number;
  waveform: OscillatorType;
  level: number;
}) {
  const osc = context.createOscillator();
  const knob = context.createConstantSource();
  const knobGain = context.createGain();
  const gain = context.createGain();
  const gate = context.createGain();
  osc.type = waveform;
  osc.frequency.value = 0;
  knob.offset.value = frequency;
  gain.gain.value = level;

  // Sequence Pitch and FM sum at frequency. The knob runs underneath and is bypassed
  // only while Pitch is patched AND the sequencer has played a note since patch load.
  knob.connect(knobGain).connect(osc.frequency);
  osc.connect(gain).connect(gate);
  knob.start();
  osc.start();
  const sequencePorts = {
    kind: "oscillator",
    pitch: osc.frequency,
    knobGain: knobGain.gain,
    gate: gate.gain,
  } satisfies NonNullable<AudioModuleRegistryItem["sequencePorts"]>;
  return {
    osc,
    knob,
    gain,
    output: gate,
    sequencePorts,
    dispose() {
      knob.stop();
      osc.stop();
      knob.disconnect();
      knobGain.disconnect();
      osc.disconnect();
      gain.disconnect();
      gate.disconnect();
    },
  };
}
