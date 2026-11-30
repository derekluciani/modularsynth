import { expect, it, vi } from "vite-plus/test";
import { makeNote, parsePattern, REST, stepDuration } from "./sequencerPattern";
import { createSequencerTransport } from "./sequencerTransport";

const a4 = makeNote({ name: "A", octave: 4 });
const a5 = makeNote({ name: "A", octave: 5 });

function setup() {
  let time = 0;
  let enabled = true;
  type Event =
    | { kind: "pitch"; value: number | null; at: number }
    | { kind: "gate"; value: boolean; at: number };
  let events: Event[] = [];
  const resume = vi.fn(async () => {
    enabled = true;
  });
  const transport = createSequencerTransport({
    now: () => time,
    isRunning: () => enabled,
    resume,
    cancelFrom: (at) => {
      events = events.filter((event) => event.at < at);
    },
    pitch: (value, at) => {
      events.push({ kind: "pitch", value, at });
    },
    gate: (value, at) => {
      events.push({ kind: "gate", value, at });
    },
  });
  return {
    transport,
    resume,
    tick: (at: number) => {
      time = at;
      transport.tick();
    },
    events: () => events,
    pitches: () => events.filter((event) => event.kind === "pitch"),
    gates: () => events.filter((event) => event.kind === "gate"),
    blockAudio: () => {
      enabled = false;
    },
  };
}

it("starts with 16 rests and validates imported fields independently", () => {
  expect(parsePattern(undefined)).toEqual({
    steps: Array(16).fill(REST),
    bpm: 120,
    rate: "sixteenth",
    loopLength: 16,
    gateLength: 75,
  });
  expect(
    parsePattern({
      bpm: 29,
      rate: "__proto__",
      loopLength: 2,
      gateLength: 99.5,
      steps: [a4, { kind: "note", pitch: 97 }, null],
    }),
  ).toEqual({
    ...parsePattern(undefined),
    loopLength: 2,
    steps: [a4, ...Array(15).fill(REST)],
  });
  expect(makeNote({ name: "C", octave: 1 })).toEqual({ kind: "note", pitch: 24 });
  expect(makeNote({ name: "C", octave: 7 })).toEqual({ kind: "note", pitch: 96 });
  expect(makeNote({ name: "C♯", octave: 7 })).toEqual(REST);
});

it.each([
  { rate: "quarter", seconds: 0.5 },
  { rate: "eighth", seconds: 0.25 },
  { rate: "sixteenth", seconds: 0.125 },
])("schedules $rate steps and default gate duration on the audio clock", ({ rate, seconds }) => {
  const { transport, tick, pitches, gates } = setup();
  const pattern = parsePattern({ rate, steps: [a4, a5], loopLength: 2 });
  expect(stepDuration(pattern)).toBe(seconds);
  transport.setPattern(pattern);
  transport.play();
  const start = 0.01;
  expect(transport.getSnapshot().transport).toEqual({ kind: "playing", playhead: null });
  tick(start);
  expect(transport.getSnapshot().transport).toEqual({ kind: "playing", playhead: 0 });
  expect(gates()).toEqual([
    { kind: "gate", value: true, at: start },
    { kind: "gate", value: false, at: start + seconds * 0.75 },
  ]);
  tick(start + seconds - 0.01);
  expect(pitches().at(-1)).toEqual({ kind: "pitch", value: 880, at: start + seconds });
  expect(transport.getSnapshot().transport).toEqual({ kind: "playing", playhead: 0 });
  tick(start + seconds + 0.001);
  expect(transport.getSnapshot().transport).toEqual({ kind: "playing", playhead: 1 });
  tick(start + 2 * seconds - 0.01);
  expect(pitches().at(-1)?.value).toBe(440);
});

it("replans imminent timing, gate, loop, and note/rest edits without rewriting the sounding step", () => {
  const { transport, tick, pitches, gates } = setup();
  const pattern = parsePattern({ bpm: 300, steps: [a4, a5, a5], loopLength: 3 });
  transport.setPattern(pattern);
  transport.play();
  tick(0.02);
  expect(pitches().map(({ value }) => value)).toEqual([440, 880]); // step 2 is already queued
  const edited = parsePattern({
    ...pattern,
    steps: [REST, a5, a5],
    bpm: 240,
    rate: "eighth",
    loopLength: 1,
    gateLength: 100,
  });
  transport.setPattern(edited);
  expect(pitches().map(({ value }) => value)).toEqual([440]);
  expect(gates()[1]).toEqual({ kind: "gate", value: false, at: 0.01 + 0.05 * 0.75 });
  expect(gates().at(-1)).toEqual({ kind: "gate", value: false, at: 0.01 + 0.05 });
  tick(0.061);
  expect(transport.getSnapshot().transport).toEqual({ kind: "playing", playhead: 0 });
  transport.setPattern({ ...edited, steps: [a5, ...edited.steps.slice(1)] });
  tick(0.11);
  expect(pitches().at(-1)).toEqual({ kind: "pitch", value: 880, at: 0.01 + 0.05 + 0.125 });
  expect(gates().at(-1)?.value).toBe(true);
  expect(transport.getSnapshot().pattern.steps.slice(1, 3)).toEqual([a5, a5]);
});

it("holds Gate across consecutive 100% notes, closes on rests, and holds pitch on rests and Stop", () => {
  const { transport, tick, pitches, gates } = setup();
  transport.setPattern(
    parsePattern({ bpm: 300, gateLength: 100, steps: [a4, a5, REST, a4], loopLength: 4 }),
  );
  transport.play();
  tick(0.06);
  tick(0.12);
  expect(transport.getSnapshot().transport).toEqual({ kind: "playing", playhead: 2 });
  expect(gates().map(({ value }) => value)).toEqual([true, false, true]);
  expect(pitches().map(({ value }) => value)).toEqual([440, 880, 440]);
  transport.stop();
  expect(transport.getSnapshot().transport.kind).toBe("stopped");
  tick(0.3);
  expect(pitches().at(-1)).toEqual({ kind: "pitch", value: 880, at: 0.12 });
  expect(gates().at(-1)).toEqual({ kind: "gate", value: false, at: 0.12 });
  transport.play();
  tick(0.32);
  expect(transport.getSnapshot().transport).toEqual({ kind: "playing", playhead: 0 });
});

it("stops and clears future notes/gates and previous pitch on legacy load", () => {
  const { transport, tick, pitches, gates, events } = setup();
  transport.setPattern(parsePattern({ bpm: 300, steps: [a4, a5] }));
  transport.play();
  tick(0.025);
  transport.load(undefined);
  tick(1);
  expect(transport.getSnapshot()).toEqual({
    pattern: parsePattern(undefined),
    transport: { kind: "stopped", needsAudio: false },
  });
  expect(events().every(({ at }) => at <= 0.025)).toBe(true);
  expect(pitches().at(-1)).toEqual({ kind: "pitch", value: null, at: 0.025 });
  expect(gates().at(-1)).toEqual({ kind: "gate", value: false, at: 0.025 });
});

it("does not resume or queue blocked MIDI Play; screen Play can enable audio", async () => {
  const { transport, resume, blockAudio, events, tick } = setup();
  blockAudio();
  transport.play();
  expect(transport.getSnapshot().transport).toEqual({ kind: "stopped", needsAudio: true });
  expect(resume).not.toHaveBeenCalled();
  await resume();
  tick(1);
  expect(events()).toEqual([]);
  expect(transport.getSnapshot().transport.kind).toBe("stopped");
  blockAudio();
  await transport.playFromScreen();
  expect(resume).toHaveBeenCalledTimes(2);
  expect(transport.getSnapshot().transport.kind).toBe("playing");
});

it("does not finish a pending screen Play after Stop or patch load", async () => {
  const { transport, resume, blockAudio } = setup();
  for (const cancel of [transport.stop, () => transport.load(undefined)]) {
    blockAudio();
    const request = transport.playFromScreen();
    cancel();
    await request;
    expect(transport.getSnapshot().transport.kind).toBe("stopped");
  }
  expect(resume).toHaveBeenCalledTimes(2);
});
