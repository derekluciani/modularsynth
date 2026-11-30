import { expect, it } from "vite-plus/test";
import melodyAndDrone from "../data/presets/Melody + Drone.json";
import { DEFAULT_PATCH } from "./defaultPatch";
import { parsePatch, parseSavedPatches } from "./parsePatch";
import { preparePatchLoad } from "./patchLoad";
import { readSequencePatch, SEQUENCER_ID } from "./sequencerPattern";
import type { AudioModuleRegistryItem } from "./types";

it("round-trips the example patch including both dedicated cable types and all steps", () => {
  const parsed = parsePatch(JSON.parse(JSON.stringify(melodyAndDrone)));
  expect(parsed).toEqual(melodyAndDrone);
  const sequence = readSequencePatch(parsed?.modules[SEQUENCER_ID])?.tracks.get("osc-1");
  expect(sequence?.steps).toHaveLength(16);
  expect(sequence?.steps.slice(0, sequence.loopLength).map(({ kind }) => kind)).toEqual([
    "note",
    "note",
    "note",
    "rest",
    "note",
    "note",
    "note",
    "rest",
  ]);
  expect(parsed?.connections.filter(({ sourceId }) => sourceId === SEQUENCER_ID)).toEqual([
    { sourceId: SEQUENCER_ID, sourceNode: "pitch", destId: "osc-1", destInput: "sequencePitch" },
    { sourceId: SEQUENCER_ID, sourceNode: "gate", destId: "osc-1", destInput: "gate" },
  ]);
});

it("preserves legacy patches and defaults malformed sequencer module data without losing the patch", () => {
  expect(parseSavedPatches(JSON.parse(JSON.stringify([null, DEFAULT_PATCH])))).toEqual([
    DEFAULT_PATCH,
  ]);
  const invalid = parsePatch({
    ...DEFAULT_PATCH,
    modules: { ...DEFAULT_PATCH.modules, [SEQUENCER_ID]: "invalid" },
    connections: [null, { sourceId: "osc-1" }],
  });
  expect(invalid).toEqual(DEFAULT_PATCH);
  expect(readSequencePatch(invalid?.modules[SEQUENCER_ID])).toBeNull();
});

it("does not restore v1 sequencer cables, but leaves unrelated cables alone", () => {
  const modules = Object.fromEntries(
    Object.keys(melodyAndDrone.modules).map((id) => [
      id,
      {
        id,
        type: "Oscillator",
        inputs: {},
        outputs: {},
        params: {},
        getState: () => ({}),
        setState: () => {},
      } satisfies AudioModuleRegistryItem,
    ]),
  );
  const legacy = {
    ...melodyAndDrone,
    modules: { ...melodyAndDrone.modules, sequencer: { bpm: 100 } },
  };
  expect(preparePatchLoad(legacy, modules)).toMatchObject({
    kind: "prepared",
    connections: melodyAndDrone.connections.filter(({ sourceId }) => sourceId !== SEQUENCER_ID),
  });
  expect(preparePatchLoad(melodyAndDrone, modules)).toMatchObject({
    kind: "prepared",
    connections: melodyAndDrone.connections,
  });
});
