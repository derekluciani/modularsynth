import { createPatchConnections } from "./patching";
import { createOscillatorVoice, createSequencerRouting } from "./sequencerAudio";
import {
  makeNote,
  OSCILLATOR_IDS,
  parsePattern,
  SEQUENCER_ID,
  type OscillatorId,
} from "./sequencerPattern";
import { createSequencerTransport } from "./sequencerTransport";
import type { AudioModuleRegistryItem, SequenceOutput } from "./types";

const SAMPLE_RATE = 48_000;
const DELAY_CHANNEL = 4;
const manualPitches = [110, 220, 330, 330];

// Run in a Chromium tab on the Vite dev server (see README).
export async function runSequencerRegression() {
  const context = new OfflineAudioContext(5, SAMPLE_RATE * 1.4, SAMPLE_RATE);
  const transport = createSequencerTransport({
    now: () => context.currentTime,
    isRunning: () => true,
    resume: () => context.resume(),
  });
  const cables = createPatchConnections();
  const state = { getState: () => ({}), setState: () => {} };
  const sourceModule: AudioModuleRegistryItem = {
    id: SEQUENCER_ID,
    type: "Sequencer",
    inputs: {},
    outputs: {},
    params: {},
    sequencePorts: createSequencerRouting(context, transport),
    ...state,
  };
  const merger = context.createChannelMerger(5);
  merger.connect(context.destination);
  const delay = context.createDelay(0.5);
  delay.delayTime.value = 0.25;
  delay.connect(merger, 0, DELAY_CHANNEL);
  const voices = OSCILLATOR_IDS.map((_, index) => {
    const voice = createOscillatorVoice({
      context,
      frequency: manualPitches[index],
      waveform: "sine",
      level: 0.5,
    });
    voice.output.connect(merger, 0, index);
    if (index === 0) voice.output.connect(delay);
    return voice;
  });

  const patch = (index: number, sourceNodeName: SequenceOutput) => {
    const voice = voices[index];
    const destModule: AudioModuleRegistryItem = {
      id: OSCILLATOR_IDS[index],
      type: "Oscillator",
      inputs: {},
      outputs: {},
      params: {},
      sequencePorts: voice.sequencePorts,
      ...state,
    };
    if (
      !cables.connect({
        sourceModule,
        sourceNodeName,
        destModule,
        destInputName: sourceNodeName === "pitch" ? "sequencePitch" : "gate",
      })
    )
      throw new Error(`Could not connect ${destModule.id} ${sourceNodeName}`);
  };

  const checkedTracks = ["osc-1", "osc-2", "osc-3"] as const;
  const mute = (id: OscillatorId, muted: boolean) =>
    transport.updatePattern(id, (pattern) => ({ ...pattern, muted }));
  const a4 = makeNote({ name: "A", octave: 4 });
  const a5 = makeNote({ name: "A", octave: 5 });
  patch(0, "pitch");
  patch(1, "gate");
  patch(2, "pitch");
  patch(2, "gate");
  for (const [index, id] of checkedTracks.entries()) {
    transport.updatePattern(id, () =>
      parsePattern({
        rate: "half",
        steps: index === 0 ? [a4, a5] : [a5],
        gateLength: index === 2 ? 10 : 90,
      }),
    );
  }
  transport.play();

  const at = (time: number, change: () => void) =>
    context.suspend(time).then(async () => {
      try {
        transport.tick();
        change();
      } finally {
        await context.resume();
      }
    });

  try {
    const changes = [
      at(0.18, () => checkedTracks.forEach((id) => mute(id, true))),
      at(0.56, () => transport.toggleSolo("osc-1")),
      at(0.72, () => transport.toggleSolo("osc-1")),
      at(0.76, () => mute("osc-2", false)),
      at(0.96, () => {}), // Schedule the next shared boundary while the Pitch track is muted.
      at(1.08, () => mute("osc-1", false)),
      at(1.2, () => {
        const cable = cables.getConnections().find(({ destModuleId }) => destModuleId === "osc-1");
        if (!cable || !cables.disconnect(cable.id)) throw new Error("Could not unplug Pitch");
      }),
    ];
    const [buffer] = await Promise.all([context.startRendering(), ...changes]);

    const check = ({
      channel,
      start,
      end,
      expected,
    }: {
      channel: number;
      start: number;
      end: number;
      expected: number | "silent";
    }) => {
      const samples = buffer.getChannelData(channel).slice(start * SAMPLE_RATE, end * SAMPLE_RATE);
      const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample ** 2, 0) / samples.length);
      const crossings = samples.reduce(
        (count, sample, index) =>
          count + Number(index > 0 && samples[index - 1] < 0 && sample >= 0),
        0,
      );
      const frequency = (crossings * SAMPLE_RATE) / samples.length;
      const passed =
        expected === "silent" ? rms < 0.0001 : rms > 0.25 && Math.abs(frequency - expected) < 16;
      if (!passed)
        throw new Error(
          `Channel ${channel} at ${start}s: expected ${expected}, got ${frequency} Hz (RMS ${rms})`,
        );
    };

    check({ channel: 0, start: 0.06, end: 0.15, expected: 440 }); // Pitch only
    check({ channel: 1, start: 0.06, end: 0.15, expected: 220 }); // Gate only, manual pitch
    check({ channel: 2, start: 0.025, end: 0.105, expected: 880 }); // Both
    check({ channel: 2, start: 0.13, end: 0.17, expected: "silent" }); // 10% gate has closed
    for (const channel of [0, 1, 2]) check({ channel, start: 0.31, end: 0.4, expected: "silent" });
    check({ channel: 3, start: 0.31, end: 0.4, expected: 330 }); // Unpatched drone
    check({ channel: DELAY_CHANNEL, start: 0.31, end: 0.4, expected: 440 }); // Already-ringing tail
    check({ channel: 0, start: 0.59, end: 0.68, expected: 440 }); // Solo overrides Mute
    check({ channel: 1, start: 0.59, end: 0.68, expected: "silent" });
    check({ channel: 0, start: 0.79, end: 0.88, expected: "silent" }); // Clearing Solo restores Mute
    check({ channel: 1, start: 0.79, end: 0.88, expected: 220 }); // Resume an already-open gate
    check({ channel: 0, start: 1.1, end: 1.19, expected: 880 }); // Resume the new pitch, not step one
    check({ channel: 1, start: 1.1, end: 1.19, expected: "silent" }); // The current step is a rest
    check({ channel: 0, start: 1.25, end: 1.35, expected: 110 }); // Manual tuning after unplugging
  } finally {
    cables.clear();
    voices.forEach((voice) => voice.dispose());
    delay.disconnect();
    merger.disconnect();
  }
}
