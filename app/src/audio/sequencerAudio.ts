import { SEQUENCER_ID, type OscillatorId } from "./sequencerPattern";
import { createSequencerTransport, type TrackAudio } from "./sequencerTransport";
import type { AudioModuleRegistryItem, OscillatorSequencePorts, SequenceOutput } from "./types";

function createSequencerSignals(context: BaseAudioContext, destination: OscillatorSequencePorts) {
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

  const automation: TrackAudio = {
    suppress: destination.suppress,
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
  return {
    automation,
    connect(output: SequenceOutput) {
      if (output === "pitch") {
        pitch.connect(destination.pitch);
        try {
          knobMute.connect(destination.knobGain);
        } catch (error) {
          pitch.disconnect(destination.pitch);
          throw error;
        }
        return () => {
          knobMute.disconnect(destination.knobGain);
          pitch.disconnect(destination.pitch);
        };
      }
      gateSmoother.connect(destination.gate);
      destination.gate.value = 0;
      return () => {
        destination.gate.value = 1;
        gateSmoother.disconnect(destination.gate);
      };
    },
    dispose() {
      for (const source of [pitch, knobMute, gate]) {
        source.stop();
        source.disconnect();
      }
      gateSmoother.disconnect();
    },
  };
}

export function createSequencerRouting(
  context: BaseAudioContext,
  transport: ReturnType<typeof createSequencerTransport>,
) {
  type VoiceRoutes = { signals: ReturnType<typeof createSequencerSignals>; users: number };
  type Routes = { voice: VoiceRoutes | null; envelopeGates: number };
  const tracks = new Map<OscillatorId, Routes>();
  function removeIfUnused(id: OscillatorId, routes: Routes) {
    if (routes.voice || routes.envelopeGates > 0) return;
    tracks.delete(id);
    transport.detach(id);
  }
  return {
    kind: "source",
    connect({ id, output, destination }) {
      const existing = tracks.get(id);
      const routes = existing ?? { voice: null, envelopeGates: 0 };
      const voice = routes.voice ?? {
        signals: createSequencerSignals(context, destination),
        users: 0,
      };
      let disconnect: () => void;
      try {
        disconnect = voice.signals.connect(output);
      } catch (error) {
        if (!routes.voice) voice.signals.dispose();
        throw error;
      }
      if (!existing) {
        tracks.set(id, routes);
        transport.attach(id, voice.signals.automation);
      } else if (!routes.voice) {
        transport.setTrackAudio(id, voice.signals.automation);
      }
      routes.voice = voice;
      voice.users++;
      return () => {
        try {
          disconnect();
        } finally {
          if (--voice.users === 0) {
            transport.setTrackAudio(id, null);
            voice.signals.dispose();
            routes.voice = null;
          }
          removeIfUnused(id, routes);
        }
      };
    },
    connectEnvelopeGate(id, destination) {
      const existing = tracks.get(id);
      const routes = existing ?? { voice: null, envelopeGates: 0 };
      if (!existing) {
        tracks.set(id, routes);
        transport.attach(id);
      }
      routes.envelopeGates++;
      const disconnect = transport.connectEnvelopeGate(id, destination);
      return () => {
        routes.envelopeGates--;
        removeIfUnused(id, routes);
        disconnect();
      };
    },
  } satisfies NonNullable<AudioModuleRegistryItem["sequencePorts"]>;
}

export function createSequencerAudio(context: AudioContext) {
  const transport = createSequencerTransport({
    now: () => context.currentTime,
    isRunning: () => context.state === "running",
    resume: () => context.resume(),
  });
  const module: AudioModuleRegistryItem = {
    id: SEQUENCER_ID,
    type: "Sequencer",
    inputs: {},
    outputs: {},
    params: {},
    sequencePorts: createSequencerRouting(context, transport),
    getState: () => transport.save(),
    setState: (state) => transport.load(state),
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
      transport.stop();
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
  const mask = context.createGain();
  osc.type = waveform;
  osc.frequency.value = 0;
  knob.offset.value = frequency;
  gain.gain.value = level;

  // Sequence Pitch and FM sum at frequency. The knob runs underneath and is bypassed
  // only while Pitch is patched AND the sequencer has played a note since patch load.
  knob.connect(knobGain).connect(osc.frequency);
  // Mask the source after its level and gate, before any downstream effects.
  osc.connect(gain).connect(gate).connect(mask);
  knob.start();
  osc.start();
  let suppressed = false;
  const sequencePorts: OscillatorSequencePorts = {
    kind: "oscillator",
    pitch: osc.frequency,
    knobGain: knobGain.gain,
    gate: gate.gain,
    suppress(next) {
      if (suppressed === next) return;
      suppressed = next;
      mask.gain.setTargetAtTime(next ? 0 : 1, context.currentTime, 0.001);
    },
  };
  return {
    osc,
    knob,
    gain,
    output: mask,
    sequencePorts,
    dispose() {
      knob.stop();
      osc.stop();
      knob.disconnect();
      knobGain.disconnect();
      osc.disconnect();
      gain.disconnect();
      gate.disconnect();
      mask.disconnect();
    },
  };
}
