import {
  ADSR_ENVELOPE_OUT,
  ADSR_GATE_IN,
  ADSR_ID,
  AMP_ENVELOPE_IN,
  createAdsrEnvelope,
  createAmpStages,
} from "./adsr";
import { createPatchConnections } from "./patching";
import { createOscillatorVoice, createSequencerRouting } from "./sequencerAudio";
import { makeNote, parseBpm, parsePattern, REST, SEQUENCER_ID } from "./sequencerPattern";
import { createSequencerTransport } from "./sequencerTransport";
import type { AudioModuleRegistryItem } from "./types";

const SAMPLE_RATE = 48_000;
const state = { getState: () => ({}), setState: () => {} };

function at(context: OfflineAudioContext, time: number, change: () => void) {
  return context.suspend(time).then(async () => {
    try {
      change();
    } finally {
      await context.resume();
    }
  });
}

function near(label: string, actual: number, expected: number, tolerance: number) {
  if (Math.abs(actual - expected) > tolerance) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`);
  }
}

async function verifyPhasesAndAmp() {
  const context = new OfflineAudioContext(1, SAMPLE_RATE, SAMPLE_RATE);
  const adsr = createAdsrEnvelope(context);
  adsr.setSettings({ attack: 0.1, decay: 0.1, sustain: 0.5, release: 0.2 });
  const amp = createAmpStages(context, 0.25);
  const input = context.createConstantSource();
  const mod = context.createConstantSource();
  mod.offset.value = 0.15;
  input.connect(amp.input);
  mod.connect(amp.input.gain);
  amp.output.connect(context.destination);
  input.start();
  mod.start();
  let unplug: (() => void) | undefined;
  try {
    const changes = [
      at(context, 0.03, () => {
        unplug = adsr.envelopeOut.connect(amp.envelopeInput);
      }),
      at(context, 0.06, () => adsr.setManualGate(true)),
      at(context, 0.11, () => adsr.setManualGate(false)),
      at(context, 0.19, () => adsr.setManualGate(true)),
      at(context, 0.42, () => amp.input.gain.setValueAtTime(0.45, context.currentTime)),
      at(context, 0.49, () => adsr.setManualGate(false)),
      at(context, 0.77, () => unplug?.()),
    ];
    const [buffer] = await Promise.all([context.startRendering(), ...changes]);
    const samples = buffer.getChannelData(0);
    const check = (name: string, time: number, expected: number) =>
      near(name, samples[Math.floor(time * SAMPLE_RATE)], expected, 0.015);
    check("unpatched Amp with modulation", 0.02, 0.4);
    check("patched, idle", 0.05, 0);
    check("attack in progress", 0.085, 0.1);
    check("early gate-off releases from partial attack", 0.15, 0.16);
    check("retrigger starts at current release level", 0.19, 0.12);
    check("attack after retrigger", 0.24, 0.26);
    check("peak", 0.29, 0.4);
    check("decay", 0.34, 0.3);
    check("sustain", 0.4, 0.2);
    check("Output Gain still scales sustain", 0.46, 0.3);
    check("release", 0.59, 0.15);
    check("end of release", 0.71, 0);
    check("unplug returns to ordinary Amp", 0.8, 0.6);
  } finally {
    unplug?.();
    input.stop();
    mod.stop();
    amp.dispose();
  }
}

async function verifySequencerGates() {
  const context = new OfflineAudioContext(2, 2 * SAMPLE_RATE, SAMPLE_RATE);
  const transport = createSequencerTransport({
    now: () => context.currentTime,
    isRunning: () => true,
    resume: () => context.resume(),
  });
  const cables = createPatchConnections();
  const adsr = createAdsrEnvelope(context);
  adsr.setSettings({ attack: 0.02, decay: 0.02, sustain: 0.5, release: 0.16 });
  const amp = createAmpStages(context, 0.5);
  const voice = createOscillatorVoice({ context, frequency: 200, waveform: "sine", level: 0.5 });
  voice.output.connect(amp.input);
  const merger = context.createChannelMerger(2);
  amp.output.connect(merger, 0, 0);
  const checkGain = context.createConstantSource();
  // Render the same envelope as both a plain level and an audible tone with no direct Gate cable.
  const meter = context.createGain();
  const unplugMeter = adsr.envelopeOut.connect(meter.gain);
  checkGain.connect(meter).connect(merger, 0, 1);
  checkGain.start();
  merger.connect(context.destination);

  const sequencer: AudioModuleRegistryItem = {
    id: SEQUENCER_ID,
    type: "Sequencer",
    inputs: {},
    outputs: {},
    params: {},
    sequencePorts: createSequencerRouting(context, transport),
    ...state,
  };
  const envelope: AudioModuleRegistryItem = {
    id: ADSR_ID,
    type: "ADSR",
    inputs: {},
    outputs: {},
    params: {},
    envelopeGateInput: adsr.gateIn,
    envelopeOutput: adsr.envelopeOut,
    ...state,
  };
  const ampModule: AudioModuleRegistryItem = {
    id: "amp",
    type: "Amp",
    inputs: { input: amp.input },
    outputs: { output: amp.output },
    params: { gain: amp.input.gain },
    envelopeInput: amp.envelopeInput,
    ...state,
  };
  const patch = (
    sourceModule: AudioModuleRegistryItem,
    sourceNodeName: string,
    destModule: AudioModuleRegistryItem,
    destInputName: string,
  ) => cables.connect({ sourceModule, sourceNodeName, destModule, destInputName });
  const note = makeNote({ name: "A", octave: 4 });
  if (
    !patch(sequencer, "gate-osc-1", envelope, ADSR_GATE_IN) ||
    !patch(sequencer, "gate-osc-2", envelope, ADSR_GATE_IN) ||
    !patch(sequencer, "gate-osc-3", envelope, ADSR_GATE_IN) ||
    !patch(envelope, ADSR_ENVELOPE_OUT, ampModule, AMP_ENVELOPE_IN)
  ) {
    throw new Error("Could not patch the track gates and Amp Envelope In");
  }
  if (
    patch(sequencer, "gate", envelope, ADSR_GATE_IN) ||
    patch(envelope, ADSR_ENVELOPE_OUT, ampModule, "input")
  ) {
    throw new Error("Accepted an incompatible control cable");
  }
  transport.updatePattern("osc-1", () =>
    parsePattern({ rate: "quarter", gateLength: 50, steps: [note, note, note] }),
  );
  transport.updatePattern("osc-2", () =>
    parsePattern({ rate: "eighth", gateLength: 90, steps: [REST, note, note, note, note, note] }),
  );
  transport.updatePattern("osc-3", () =>
    parsePattern({ rate: "quarter", gateLength: 90, steps: [REST, note] }),
  );
  const unplugGate = (port: string) => {
    const cable = cables.getConnections().find(({ sourceNodeName }) => sourceNodeName === port);
    if (!cable || !cables.disconnect(cable.id)) throw new Error(`Could not unplug ${port}`);
  };
  transport.play();
  // No React subscription: these are calls from the same audio clock the live scheduler uses.
  const tickAt = (time: number, change: () => void = () => {}) =>
    at(context, time, () => {
      transport.tick();
      change();
    });
  try {
    const changes = [
      tickAt(0.21), // Track 2 starts exactly as track 1 closes at 0.260s.
      tickAt(0.46, () => {
        // Replace a step already in lookahead twice, before it can sound.
        transport.updatePattern("osc-1", (pattern) => ({ ...pattern, gateLength: 10 }));
        transport.updatePattern("osc-1", (pattern) => ({ ...pattern, gateLength: 50 }));
      }),
      tickAt(0.548, () => unplugGate("gate-osc-3")), // Other gates remain open.
      tickAt(0.56, () =>
        transport.updatePattern("osc-2", (pattern) => ({ ...pattern, muted: true })),
      ),
      tickAt(0.58, () => transport.toggleSolo("osc-2")), // Already-open, muted Solo takes over without a retrigger.
      tickAt(0.61, () => transport.toggleSolo("osc-2")),
      tickAt(0.63, () => unplugGate("gate-osc-1")), // Only the muted gate remains.
      tickAt(0.68, () => adsr.setManualGate(true)), // Retrigger during Release.
      tickAt(0.72, () => {
        transport.setBpm(parseBpm(230));
        transport.setBpm(parseBpm(90));
        transport.setBpm(parseBpm(120));
        transport.toggleSolo("osc-2");
      }),
      tickAt(0.75, () => transport.stop()), // Stop can't close a manually held gate.
      tickAt(0.86, () => adsr.setManualGate(false)),
      tickAt(1.1, () => transport.play()), // First step of track 2 is a rest.
      tickAt(1.3),
      tickAt(1.42, () => {
        transport.setBpm(parseBpm(240));
        transport.setBpm(parseBpm(120));
      }),
      tickAt(1.46, () => transport.stop()), // Now the sequencer alone is sustaining.
      tickAt(1.7),
    ];
    const [buffer] = await Promise.all([context.startRendering(), ...changes]);
    const levels = buffer.getChannelData(1);
    const check = (name: string, time: number, expected: number, tolerance = 0.03) =>
      near(name, levels[Math.floor(time * SAMPLE_RATE)], expected, tolerance);
    check("unstressed sustain", 0.25, 0.5);
    check("simultaneous handoff does not retrigger", 0.28, 0.5);
    check("rest between gates begins release", 0.5, 0.45);
    check("overlap sustains when one of several held cables is removed", 0.555, 0.5);
    check("Mute and Solo handoff", 0.6, 0.5);
    check("last eligible cable removed", 0.67, 0.375);
    check("manual gate survives rapid replan and Stop", 0.81, 0.5);
    check("manual last gate releases", 0.94, 0.25);
    check("only muted Solo's rest after restart", 1.2, 0);
    check("no jump/retrigger after a rapid replan during sustain", 1.44, 0.5);
    check("Stop releases the sequencer-only gate", 1.54, 0.25);
    check("no scheduled gate remains after Stop", 1.75, 0);
    for (let index = 1; index < levels.length; index++) {
      near(
        `envelope continuity at ${index / SAMPLE_RATE}s`,
        levels[index],
        levels[index - 1],
        0.002,
      );
    }
    const samples = buffer.getChannelData(0).slice(1.5 * SAMPLE_RATE, 1.55 * SAMPLE_RATE);
    const rms = Math.sqrt(
      samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length,
    );
    near("release tail through Amp without a direct oscillator gate", rms, 0.052, 0.01);
  } finally {
    cables.clear();
    unplugMeter();
    checkGain.stop();
    voice.dispose();
    amp.dispose();
    merger.disconnect();
  }
}

export async function runAdsrAudioRegression() {
  await verifyPhasesAndAmp();
  await verifySequencerGates();
}
