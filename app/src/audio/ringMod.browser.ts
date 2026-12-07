import { createPatchConnections } from "./patching";
import { createRingMod, RING_MOD_ID } from "./ringMod";
import type { AudioModuleRegistryItem } from "./types";

const SAMPLE_RATE = 48000;
const STEP_SECONDS = 0.4;
const state = { getState: () => ({}), setState: () => {} };

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

async function renderGraph(
  scenario: (options: {
    context: OfflineAudioContext;
    ring: ReturnType<typeof createRingMod>;
    patch: (source: AudioNode, input: "input" | "mod", type: "Oscillator" | "LFO") => () => void;
  }) => (() => void)[],
  suspendDuringFadeAt?: number,
) {
  const context = new OfflineAudioContext(1, SAMPLE_RATE * 4, SAMPLE_RATE);
  // Keep the spectral fixture independent of the rack defaults.
  const ring = createRingMod({ context, frequency: 100, mix: 1 });
  ring.output.connect(context.destination);
  const destModule: AudioModuleRegistryItem = {
    id: RING_MOD_ID,
    type: "RingMod",
    inputs: { input: ring.input, mod: ring.modInput },
    outputs: { output: ring.output },
    params: {},
    ringMod: ring,
    ...state,
  };
  const cables = createPatchConnections();
  let nextId = 0;
  const changes = scenario({
    context,
    ring,
    patch(source, destInputName, type) {
      const id = `test-${++nextId}`;
      assert(
        cables.connect({
          sourceModule: { id, type, inputs: {}, outputs: { output: source }, params: {}, ...state },
          sourceNodeName: "output",
          destModule,
          destInputName,
        }),
        `Could not connect ${id} to ${destInputName}`,
      );
      return () => {
        const cable = cables.getConnections().find(({ sourceModuleId }) => sourceModuleId === id);
        assert(!!cable && cables.disconnect(cable.id), `Could not disconnect ${id}`);
      };
    },
  });
  const edits: { time: number; change: () => void | Promise<void> }[] = changes.map(
    (change, index) => ({ time: (index + 1) * STEP_SECONDS, change }),
  );
  if (suspendDuringFadeAt !== undefined) {
    edits.push({
      time: suspendDuringFadeAt,
      // Outwait the fade in wall time while keeping the audio clock frozen.
      change: () => new Promise<void>((resolve) => setTimeout(resolve, 75)),
    });
    edits.sort((a, b) => a.time - b.time);
  }
  // Patch edits and the extra pause occur at known render quantum boundaries.
  const suspensions = edits.map(({ time, change }) => ({ paused: context.suspend(time), change }));
  const rendering = context.startRendering();
  try {
    for (const { paused, change } of suspensions) {
      await paused;
      await change();
      await context.resume();
    }
    return (await rendering).getChannelData(0);
  } finally {
    cables.clear();
    ring.dispose();
  }
}

function amplitude(samples: Float32Array, hz: number) {
  let real = 0;
  let imaginary = 0;
  for (const [i, sample] of samples.entries()) {
    const phase = (2 * Math.PI * hz * i) / SAMPLE_RATE;
    real += sample * Math.cos(phase);
    imaginary += sample * Math.sin(phase);
  }
  return (2 * Math.hypot(real, imaginary)) / samples.length;
}

export async function runRingModRegression() {
  const samples = await renderGraph(({ context, ring, patch }) => {
    const sine = (frequency: number) => {
      const source = new OscillatorNode(context, { type: "sine", frequency });
      source.start();
      return source;
    };
    const carrier = sine(440);
    const audioMod = sine(250);
    const slowMod = sine(10);
    const silent = new ConstantSourceNode(context, { offset: 0 });
    silent.start();
    let removeAudioMod = () => {};
    let removeSlowMod = () => {};
    return [
      () => patch(carrier, "input", "Oscillator"),
      () => ring.setMix(0.5),
      () => {
        ring.setMix(0);
        removeAudioMod = patch(audioMod, "mod", "Oscillator");
        assert(ring.hasExternalModulator(), "First Mod In cable should take control");
      },
      () => ring.setMix(1),
      () => {
        removeSlowMod = patch(slowMod, "mod", "LFO");
      },
      () => {
        removeAudioMod();
        assert(ring.hasExternalModulator(), "A remaining cable should keep control");
      },
      () => {
        removeSlowMod();
        assert(!ring.hasExternalModulator(), "Removing the last cable should restore the sine");
      },
      () => patch(silent, "mod", "LFO"),
    ];
  });
  const frequencies = [190, 340, 430, 440, 450, 540, 690];
  const cases: { label: string; peaks: Record<number, number> }[] = [
    { label: "no Audio In", peaks: {} },
    { label: "100% wet, bipolar internal sine", peaks: { 340: 0.5, 540: 0.5 } },
    { label: "50% wet", peaks: { 340: 0.25, 440: 0.5, 540: 0.25 } },
    { label: "0% wet with Mod In", peaks: { 440: 1 } },
    { label: "audio-rate replacement", peaks: { 190: 0.5, 690: 0.5 } },
    { label: "sum of audio and LFO", peaks: { 190: 0.5, 430: 0.5, 450: 0.5, 690: 0.5 } },
    { label: "remove the audio modulator", peaks: { 430: 0.5, 450: 0.5 } },
    { label: "remove the last cable", peaks: { 340: 0.5, 540: 0.5 } },
    { label: "silent patched source", peaks: {} },
  ];
  for (const [index, { label, peaks }] of cases.entries()) {
    // Measure an integer number of periods for all tones, after fades have settled.
    const start = Math.round((index * STEP_SECONDS + 0.1) * SAMPLE_RATE);
    const window = samples.subarray(start, start + 0.2 * SAMPLE_RATE);
    if (Object.keys(peaks).length === 0) {
      assert(
        window.every((sample) => sample === 0),
        `${label}: expected silence`,
      );
    } else {
      for (const hz of frequencies) {
        const measured = amplitude(window, hz);
        assert(Math.abs(measured - (peaks[hz] ?? 0)) < 0.002, `${label}: ${hz} Hz was ${measured}`);
      }
    }
  }

  const transitions = await renderGraph(
    ({ context, ring, patch }) => {
      const constant = (offset: number) => {
        const source = new ConstantSourceNode(context, { offset });
        source.start();
        return source;
      };
      patch(constant(1), "input", "Oscillator");
      const modulator = constant(-1);
      let removeMod = () => {};
      return [
        () => {
          removeMod = patch(modulator, "mod", "Oscillator");
        },
        () => ring.setMix(0), // Transition from -1 to +1 without an abrupt step.
        () => ring.setMix(1),
        () => removeMod(),
      ];
    },
    4 * STEP_SECONDS + 256 / SAMPLE_RATE,
  ); // Pause two render quanta into cable removal.
  const maxJump = transitions.reduce(
    (max, value, i) => (i === 0 ? 0 : Math.max(max, Math.abs(value - transitions[i - 1]))),
    0,
  );
  assert(maxJump < 0.025, `Mix/source transition introduced a sample jump of ${maxJump}`);
  return { cases: cases.map(({ label }) => label), maxJump };
}
