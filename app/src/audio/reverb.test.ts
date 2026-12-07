import { expect, it } from "vite-plus/test";
import { parseReverbSettings } from "./reverb";

it("defaults missing and invalid settings without coercing strings or accepting non-finite numbers", () => {
  const defaults = { style: "Room", decay: 1.5, mix: 0.25, preDelay: 0, tone: 0.5 };
  expect(parseReverbSettings({})).toEqual(defaults);
  expect(
    parseReverbSettings({
      style: "hall",
      decay: NaN,
      mix: "0",
      preDelay: Infinity,
      tone: -Infinity,
    }),
  ).toEqual(defaults);
  expect(parseReverbSettings({ tone: 0.2, mix: null })).toEqual({ ...defaults, tone: 0.2 });
});

it("keeps valid fractional values and clamps finite values at each endpoint", () => {
  const settings = { style: "Plate", decay: 3.25, mix: 0.311, preDelay: 33.3, tone: 0.8 };
  expect(parseReverbSettings(settings)).toEqual(settings);
  expect(
    parseReverbSettings({ style: "Hall", decay: -2, mix: 19, preDelay: 201, tone: -1 }),
  ).toEqual({
    style: "Hall",
    decay: 0.1,
    mix: 1,
    preDelay: 200,
    tone: 0,
  });
  expect(parseReverbSettings({ style: "Room", decay: 10, mix: -1, preDelay: -1, tone: 2 })).toEqual(
    {
      style: "Room",
      decay: 8,
      mix: 0,
      preDelay: 0,
      tone: 1,
    },
  );
});
