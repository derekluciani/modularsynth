import { expect, it, vi } from "vite-plus/test";
import { makeNote, parseBpm, parsePattern, REST, type OscillatorId } from "./sequencerPattern";
import { createSequencerTransport } from "./sequencerTransport";

const a4 = makeNote({ name: "A", octave: 4 });
const a5 = makeNote({ name: "A", octave: 5 });

function setup() {
  let time = 0;
  let enabled = true;
  const resume = vi.fn(async () => {
    enabled = true;
  });
  const transport = createSequencerTransport({ now: () => time, isRunning: () => enabled, resume });
  function attach(id: OscillatorId, input?: unknown) {
    type Event = { kind: "pitch" | "gate"; value: number | boolean | null; at: number };
    let events: Event[] = [];
    const suppress = vi.fn();
    transport.attach(id, {
      cancelFrom: (at) => {
        events = events.filter((event) => event.at < at);
      },
      pitch: (value, at) => events.push({ kind: "pitch", value, at }),
      gate: (value, at) => events.push({ kind: "gate", value, at }),
      suppress,
    });
    if (input) transport.updatePattern(id, () => parsePattern(input));
    return {
      pitches: () => events.filter(({ kind }) => kind === "pitch"),
      gates: () => events.filter(({ kind }) => kind === "gate"),
      view: () => transport.getSnapshot().tracks.find((track) => track.id === id),
      suppress,
    };
  }
  return {
    transport,
    attach,
    resume,
    tick: (at: number) => {
      time = at;
      transport.tick();
    },
    blockAudio: () => {
      enabled = false;
    },
  };
}

it("defaults to sixteen rests, validates fields independently, and accepts only the v2 Gate options", () => {
  const defaults = {
    steps: Array(16).fill(REST),
    rate: "eighth",
    loopLength: 16,
    gateLength: 90,
    muted: false,
  };
  expect(parsePattern(undefined)).toEqual(defaults);
  expect(
    parsePattern({
      rate: "__proto__",
      loopLength: 2,
      gateLength: 100,
      steps: [a4, { kind: "note", pitch: 97 }],
    }),
  ).toEqual({
    ...defaults,
    loopLength: 2,
    steps: [a4, ...Array(15).fill(REST)],
  });
  expect(parseBpm(29)).toBe(120);
});

it.each([
  { rate: "whole", seconds: 2 },
  { rate: "half", seconds: 1 },
  { rate: "quarter", seconds: 0.5 },
  { rate: "eighth", seconds: 0.25 },
  { rate: "sixteenth", seconds: 0.125 },
])(
  "schedules $rate against the shared audio clock and wraps independently",
  ({ rate, seconds }) => {
    const { transport, attach, tick } = setup();
    const slower = attach("osc-1", { rate, steps: [a4], loopLength: 1, gateLength: 25 });
    const faster = attach("osc-2", { rate: "sixteenth", steps: [a5, REST, a5], loopLength: 3 });
    transport.play();
    const start = 0.01;
    expect(slower.view()?.playhead).toBeNull();
    tick(start);
    expect([slower.view()?.playhead, faster.view()?.playhead]).toEqual([0, 0]);
    expect(slower.pitches()[0]).toEqual({ kind: "pitch", value: 440, at: start });
    expect(faster.pitches()[0]).toEqual({ kind: "pitch", value: 880, at: start });
    expect(slower.gates().at(1)).toEqual({
      kind: "gate",
      value: false,
      at: start + seconds * 0.25,
    });
    tick(start + seconds - 0.01);
    tick(start + seconds + 0.001);
    expect(slower.pitches().at(-1)).toEqual({ kind: "pitch", value: 440, at: start + seconds });
    expect(faster.view()?.playhead).toBe(Math.round(seconds / 0.125) % 3);
  },
);

it("joins on the next quarter note without restarting a running track, even after a tempo edit", () => {
  const { transport, attach, tick } = setup();
  const first = attach("osc-1", { rate: "sixteenth" });
  transport.play();
  tick(0.26); // beat 0.5 at 120 BPM
  transport.setBpm(parseBpm(60));
  const late = attach("osc-3", { rate: "half", steps: [a5] });
  tick(0.74);
  expect(first.view()?.playhead).toBe(3);
  expect(late.view()?.playhead).toBeNull();
  expect(late.pitches()).toEqual([{ kind: "pitch", value: 880, at: 0.76 }]);
  tick(0.76);
  expect(first.view()?.playhead).toBe(4);
  expect(late.view()?.playhead).toBe(0);
});

it("silently advances suppressed tracks, transfers Solo, and restores manual Mute/current step", () => {
  const { transport, attach, tick } = setup();
  const first = attach("osc-1", { rate: "sixteenth", steps: [a4, a5, a4, a5], muted: true });
  const second = attach("osc-2", { rate: "eighth" });
  transport.play();
  tick(0.15);
  expect(first.suppress).toHaveBeenLastCalledWith(true);
  expect(first.view()?.playhead).toBeNull();
  expect(first.pitches().at(-1)?.value).toBe(880);
  transport.toggleSolo("osc-1");
  expect(first.suppress).toHaveBeenLastCalledWith(false);
  expect(first.view()).toMatchObject({ pattern: { muted: true }, solo: true, playhead: 1 });
  expect(second.view()?.playhead).toBeNull();
  tick(0.27);
  transport.toggleSolo("osc-2");
  expect(second.view()).toMatchObject({ solo: true, playhead: 1 });
  expect(first.view()).toMatchObject({ solo: false, playhead: null });
  transport.updatePattern("osc-1", (pattern) => ({ ...pattern, muted: false }));
  expect(first.suppress).toHaveBeenLastCalledWith(true);
  transport.toggleSolo("osc-2");
  expect(first.suppress).toHaveBeenLastCalledWith(false);
  expect(first.view()?.playhead).toBe(2);
});

it("stops on the last detach, preserves BPM, and reconnects with stopped defaults", async () => {
  const { transport, attach, tick, blockAudio, resume } = setup();
  const first = attach("osc-1", { muted: true, steps: [a4] });
  attach("osc-2");
  transport.setBpm(parseBpm(138));
  transport.play();
  transport.toggleSolo("osc-1");
  transport.detach("osc-1");
  expect(first.suppress).toHaveBeenLastCalledWith(false);
  tick(0.02);
  expect(transport.getSnapshot().tracks[0]).toMatchObject({
    id: "osc-2",
    solo: false,
    playhead: 0,
  });
  transport.detach("osc-2");
  expect(transport.getSnapshot()).toMatchObject({
    bpm: 138,
    tracks: [],
    transport: { kind: "stopped" },
  });
  blockAudio();
  transport.play();
  await transport.playFromScreen();
  expect(resume).not.toHaveBeenCalled();
  expect(attach("osc-1").view()).toMatchObject({
    pattern: parsePattern(undefined),
    playhead: null,
  });
});

it("replans unplayed changes, preserves the sounding note until the boundary, and cancels on Stop", () => {
  const { transport, attach, tick } = setup();
  const first = attach("osc-1", { rate: "sixteenth", steps: [a4, a5] });
  transport.setBpm(parseBpm(300));
  transport.play();
  tick(0.02);
  expect(first.pitches().map(({ value }) => value)).toEqual([440, 880]);
  transport.updatePattern("osc-1", () => parsePattern({ steps: [REST], loopLength: 1 }));
  expect(first.pitches().map(({ value }) => value)).toEqual([440]);
  expect(first.gates()[1]?.at).toBeCloseTo(0.055);
  tick(0.061);
  expect(first.view()?.playhead).toBe(0);
  transport.stop();
  expect(first.pitches().at(-1)).toEqual({ kind: "pitch", value: 440, at: 0.061 });
  expect(first.gates().at(-1)).toEqual({ kind: "gate", value: false, at: 0.061 });
  expect(first.view()?.playhead).toBeNull();
});

it("round-trips attached patterns and manual Mute, never Solo or transport state", () => {
  const { transport, attach, tick } = setup();
  const first = attach("osc-1", { muted: true, steps: [a4] });
  const second = attach("osc-4", { rate: "quarter", gateLength: 50, loopLength: 3, steps: [a5] });
  transport.setBpm(parseBpm(147));
  transport.toggleSolo("osc-1");
  transport.play();
  tick(0.02);
  const saved = transport.save();
  expect(saved).toEqual({
    version: 2,
    bpm: 147,
    tracks: { "osc-1": first.view()?.pattern, "osc-4": second.view()?.pattern },
  });
  transport.load(JSON.parse(JSON.stringify(saved)));
  expect(transport.getSnapshot().transport.kind).toBe("stopped");
  expect(first.view()).toMatchObject({
    solo: false,
    playhead: null,
    pattern: { muted: true, steps: [a4, ...Array(15).fill(REST)] },
  });
  expect(second.view()?.pattern).toEqual(saved.tracks["osc-4"]);
  expect(first.suppress).toHaveBeenLastCalledWith(true);
  expect(second.suppress).toHaveBeenLastCalledWith(false);
  expect(first.gates().at(-1)).toEqual({ kind: "gate", value: false, at: 0.02 });
  expect(first.pitches().at(-1)).toEqual({ kind: "pitch", value: null, at: 0.02 });
  transport.detach("osc-1");
  transport.load(saved);
  expect(transport.save().tracks).not.toHaveProperty("osc-1");
  expect(attach("osc-1").view()?.pattern).toEqual(parsePattern(undefined));
});

it("does not queue blocked MIDI Play; screen Play can enable audio but Stop cancels it", async () => {
  const { transport, attach, resume, blockAudio, tick } = setup();
  const first = attach("osc-2");
  blockAudio();
  transport.play();
  expect(transport.getSnapshot().transport).toEqual({ kind: "stopped", needsAudio: true });
  expect(resume).not.toHaveBeenCalled();
  await resume();
  tick(1);
  expect(first.gates()).toEqual([]);
  blockAudio();
  const request = transport.playFromScreen();
  transport.stop();
  await request;
  expect(transport.getSnapshot().transport.kind).toBe("stopped");
  blockAudio();
  await transport.playFromScreen();
  expect(resume).toHaveBeenCalledTimes(3);
  expect(transport.getSnapshot().transport.kind).toBe("playing");
});
