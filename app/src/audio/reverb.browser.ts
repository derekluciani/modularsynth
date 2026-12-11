import { createReverb, REVERB_DEFAULTS, REVERB_STYLES } from "./reverb";

type Settings = Parameters<typeof createReverb>[1];
const rate = 48000;
const frame = (time: number) => Math.round(rate * time);

function check(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

function energy(signal: Float32Array, from: number, to: number) {
  return signal.subarray(frame(from), frame(to)).reduce((sum, value) => sum + value ** 2, 0);
}

function distance(first: Float32Array, second: Float32Array) {
  return first.reduce((max, value, index) => Math.max(max, Math.abs(value - second[index])), 0);
}

function makeGraph(settings: Partial<Settings> = {}, duration = 2.5) {
  const context = new OfflineAudioContext(2, frame(duration), rate);
  // Audition a longer, brighter response than the dry factory setting.
  const graph = createReverb(context, { ...REVERB_DEFAULTS, decay: 1.5, tone: 0.5, ...settings });
  graph.output.connect(context.destination);
  return { context, graph };
}

async function impulse(settings: Partial<Settings>, dispose = false) {
  const { context, graph } = makeGraph(settings);
  const input = context.createBufferSource();
  // Keep the source's stereo channel layout stable while feeding silence after the impulse.
  input.buffer = context.createBuffer(2, context.length, rate);
  input.buffer.getChannelData(0)[0] = 1;
  input.buffer.getChannelData(1)[2] = -0.5;
  input.connect(graph.input);
  input.start();
  if (dispose) graph.dispose();
  const rendered = await context.startRendering();
  graph.dispose();
  return [rendered.getChannelData(0), rendered.getChannelData(1)];
}

function sharpness(signal: Float32Array) {
  // First-difference energy relative to total energy weights higher frequencies.
  let differences = 0;
  for (let index = 1; index < signal.length; index++) {
    differences += (signal[index] - signal[index - 1]) ** 2;
  }
  return differences / energy(signal, 0, 2.5);
}

async function renderTransitions(mix: number, edit: boolean) {
  const { context, graph } = makeGraph({ mix }, 1.2);
  const input = context.createOscillator();
  input.frequency.value = 197;
  input.connect(graph.input);
  input.start();
  // Retarget repeatedly before any fade can finish. Offline suspend gives exact
  // audio-time edits without depending on the machine's real-time speed.
  const actions = edit
    ? [...Array.from({ length: 24 }, (_, index) => 0.4 + index * 0.007), 0.76].map((time, index) =>
        context.suspend(time).then(async () => {
          graph.setSettings({
            style: index === 24 ? "Hall" : REVERB_STYLES[(index + 2) % REVERB_STYLES.length],
            decay: index % 2 === 0 ? 0.1 : 8,
            preDelay: 0,
            tone: 0.5,
            mix,
          });
          await context.resume();
        }),
      )
    : [];
  const [rendered] = await Promise.all([context.startRendering(), ...actions]);
  graph.dispose();
  return rendered.getChannelData(0);
}

export async function runReverbRegression() {
  const [dry, right] = await impulse({ mix: 0, style: "Hall", tone: 0, preDelay: 200 });
  check(dry[0] === 1 && energy(dry, 0, 2.5) === 1, "Dry bypass changed left input");
  check(right[2] === -0.5 && energy(right, 0, 2.5) === 0.25, "Dry bypass changed right input");
  const [room] = await impulse({ mix: 1 });
  check(energy(room, 0, 0.005) < 1e-12, "Fully wet output leaked dry audio");
  check(energy(room, 0.23, 0.55) > 1e-6, "No wet tail after the brief input stopped");
  const [blend] = await impulse({ mix: 0.25 });
  check(
    blend[0] === 0.75 &&
      distance(
        blend.subarray(4),
        room.subarray(4).map((v) => v * 0.25),
      ) < 1e-7,
    "Mix did not linearly blend dry and wet",
  );
  const [repeat] = await impulse({ mix: 1 });
  check(distance(room, repeat) < 1e-7, "Reverb rendering is not deterministic");

  const [hall] = await impulse({ mix: 1, style: "Hall" });
  const [plate] = await impulse({ mix: 1, style: "Plate" });
  const onset = (signal: Float32Array) => signal.findIndex((sample) => Math.abs(sample) > 1e-5);
  check(onset(plate) < onset(room) && onset(room) < onset(hall), "Styles share an onset");
  check(energy(room, 0.006, 0.02) > energy(hall, 0.02, 0.05) * 2, "Room lacks close reflections");
  check(energy(hall, 0.065, 0.13) > energy(hall, 0.022, 0.065) * 2, "Hall lacks a bloom");
  check(sharpness(plate) > sharpness(hall) * 1.25, "Plate is not brighter than Hall");
  for (const style of REVERB_STYLES) {
    const [short] = await impulse({ style, mix: 1, decay: 0.1 });
    const [long] = await impulse({ style, mix: 1, decay: 8 });
    check(
      energy(long, 0.6, 1.4) > Math.max(1e-7, energy(short, 0.6, 1.4) * 100),
      `${style}: long Decay did not extend the tail`,
    );
  }

  const [delayed] = await impulse({ mix: 1, preDelay: 150 });
  const shift = frame(0.15);
  check(
    Math.abs(onset(delayed) - onset(room) - shift) <= 1,
    "Pre-delay did not shift wet onset by 150 ms",
  );
  const shiftedError = distance(delayed.subarray(shift), room.slice(0, delayed.length - shift));
  check(
    shiftedError < 0.0001,
    `Pre-delay changed the wet response instead of shifting it (${shiftedError})`,
  );
  const [partial] = await impulse({ mix: 0.25, preDelay: 150 });
  check(
    partial[0] === 0.75 &&
      distance(
        partial.subarray(4),
        delayed.subarray(4).map((v) => v * 0.25),
      ) < 1e-7,
    "Pre-delay moved the mixed dry input",
  );
  const [dark] = await impulse({ mix: 1, tone: 0 });
  const [bright] = await impulse({ mix: 1, tone: 1 });
  check(sharpness(bright) > sharpness(dark) * 8, "Tone did not open the wet high frequencies");

  const [dryReference, dryEdited, wetReference, wetEdited] = await Promise.all([
    renderTransitions(0, false),
    renderTransitions(0, true),
    renderTransitions(1, false),
    renderTransitions(1, true),
  ]);
  check(distance(dryEdited, dryReference) < 1e-7, "Style/Decay edits disturbed unity dry audio");
  check(
    distance(wetEdited.subarray(frame(0.58)), wetReference.subarray(frame(0.58))) > 0.02,
    "Style/Decay edits never reached the wet path",
  );
  // A steady sine has a known sample-to-sample recurrence. Excess over it
  // measures clicks without confusing the normal waveform slope for a jump.
  const coefficient = 2 * Math.cos((2 * Math.PI * 197) / rate);
  let maxJump = 0;
  for (let index = frame(0.38); index < frame(1.15); index++) {
    const expected = coefficient * wetEdited[index - 1] - wetEdited[index - 2];
    maxJump = Math.max(maxJump, Math.abs(wetEdited[index] - expected));
  }
  check(maxJump < 0.002, `Style/Decay introduced a jump of ${maxJump}`);
  for (let time = 0.38; time < 1.1; time += 0.025) {
    check(energy(wetEdited, time, time + 0.025) > 1e-3, `Wet output dropped out at ${time}`);
  }
  check(
    (await impulse({ mix: 0.5 }, true)).every((channel) => energy(channel, 0, 2.5) === 0),
    "Disposal left a signal path",
  );
  return { maxJump };
}
