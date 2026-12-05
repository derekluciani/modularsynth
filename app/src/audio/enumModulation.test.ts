import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  createEnumControl,
  enumBand,
  FILTER_TYPE_OPTIONS,
  parseShape,
  SHAPE_OPTIONS,
} from "./enumModulation";

it("uses the dropdown order, upper bands at exact first thresholds, and clamped endpoints", () => {
  expect(
    [-20, -1, -0.5, 0, 0.5, 1, 20].map(
      (level) =>
        SHAPE_OPTIONS[
          enumBand({ level, bandCount: SHAPE_OPTIONS.length, previous: undefined }) ?? -1
        ]?.label,
    ),
  ).toEqual(["Sine", "Sine", "Square", "Sawtooth", "Triangle", "Triangle", "Triangle"]);
  expect(
    [-20, -1, -1 / 3, 0, 1 / 3, 1, 20].map(
      (level) =>
        FILTER_TYPE_OPTIONS[
          enumBand({ level, bandCount: FILTER_TYPE_OPTIONS.length, previous: undefined }) ?? -1
        ]?.label,
    ),
  ).toEqual(["Lowpass", "Lowpass", "Bandpass", "Bandpass", "Highpass", "Highpass", "Highpass"]);
});

it("holds inside hysteresis in both directions at every boundary but jumps across multiple bands", () => {
  for (const [bandCount, boundaries] of [
    [4, [-0.5, 0, 0.5]],
    [3, [-1 / 3, 1 / 3]],
  ] satisfies [number, number[]][]) {
    boundaries.forEach((boundary, lower) => {
      const upper = lower + 1;
      expect(enumBand({ level: boundary + 0.015, bandCount, previous: lower })).toBe(lower);
      expect(enumBand({ level: boundary + 0.025, bandCount, previous: lower })).toBe(upper);
      expect(enumBand({ level: boundary - 0.015, bandCount, previous: upper })).toBe(upper);
      expect(enumBand({ level: boundary - 0.025, bandCount, previous: upper })).toBe(lower);
    });
    expect(enumBand({ level: 9, bandCount, previous: 0 })).toBe(bandCount - 1);
    expect(enumBand({ level: -9, bandCount, previous: bandCount - 1 })).toBe(0);
  }
});

it.each([NaN, Infinity, -Infinity])("ignores non-finite level %s", (level) => {
  expect(enumBand({ level, bandCount: 4, previous: undefined })).toBeUndefined();
  expect(enumBand({ level, bandCount: 4, previous: 2 })).toBe(2);
});

// Use clock and node doubles for the polling lifecycle; the browser regression uses native nodes.
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("uses fresh samples, applies each change once, and cleans up only its own tap", () => {
  vi.useFakeTimers();
  let level = NaN;
  const tap = {
    fftSize: 0,
    getFloatTimeDomainData: vi.fn((buffer: Float32Array) => {
      buffer[buffer.length - 1] = level;
    }),
  };
  const context = {
    state: "suspended",
    currentTime: 0,
    sampleRate: 48000,
    createAnalyser: () => tap,
  };
  const connect = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal(
    "GainNode",
    class {
      context = context;
      connect = connect;
      disconnect = disconnect;
    },
  );
  vi.stubGlobal("OfflineAudioContext", class {});
  const source = new GainNode(new OfflineAudioContext(1, 128, 48000));
  const control = createEnumControl({
    initial: "triangle",
    options: SHAPE_OPTIONS,
    parse: parseShape,
  });
  const apply = vi.fn();
  const unbind = control.bind(apply);
  const publish = vi.fn();
  const unsubscribe = control.subscribe(publish);
  const detach = control.connect(source);
  expect(connect).toHaveBeenCalledExactlyOnceWith(tap);
  expect(control.getSnapshot()).toEqual({ value: "triangle", modulated: true });
  vi.advanceTimersByTime(100);
  context.state = "running";
  vi.advanceTimersByTime(100);
  expect(tap.getFloatTimeDomainData).not.toHaveBeenCalled();
  context.currentTime = 0.2;
  vi.advanceTimersByTime(100);
  expect(control.getSnapshot().value).toBe("triangle");
  level = 0;
  vi.advanceTimersByTime(100);
  expect(control.getSnapshot().value).toBe("sawtooth");
  expect(control.getManual()).toBe("triangle");
  expect(apply.mock.calls).toEqual([["triangle"], ["sawtooth"]]);
  expect(publish).toHaveBeenCalledTimes(2);

  level = -1;
  context.state = "suspended";
  vi.advanceTimersByTime(100);
  expect(control.getSnapshot().value).toBe("sawtooth");
  // A source might disconnect its outputs before unregistering its module.
  disconnect.mockImplementationOnce(() => {
    throw new DOMException("Gone", "InvalidAccessError");
  });
  expect(detach).toThrow("Gone");
  expect(disconnect).toHaveBeenCalledExactlyOnceWith(tap);
  expect(apply).toHaveBeenLastCalledWith("triangle");
  expect(control.getSnapshot()).toEqual({ value: "triangle", modulated: false });
  tap.getFloatTimeDomainData.mockClear();
  context.state = "running";
  context.currentTime = 1;
  vi.advanceTimersByTime(100);
  expect(tap.getFloatTimeDomainData).not.toHaveBeenCalled();

  // After reconnecting a level on the other side of a boundary is not held by stale hysteresis.
  const detachReplacement = control.connect(source);
  level = -0.005;
  context.currentTime = 2;
  vi.advanceTimersByTime(100);
  expect(control.getSnapshot().value).toBe("square");
  detachReplacement();
  unsubscribe();
  unbind();
  expect(vi.getTimerCount()).toBe(0);
});
