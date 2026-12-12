import { afterEach, expect, it, vi } from "vite-plus/test";
import { ADSR_ID } from "./adsr";
import { createPatchLoadLifecycle } from "./patchLoadLifecycle";
import { createPatchConnections } from "./patching";
import { REVERB_ID } from "./reverb";
import { RING_MOD_ID } from "./ringMod";
import { createSequencerTransport } from "./sequencerTransport";
import type { AudioModuleRegistryItem, Patch, RandomWorklet, SerializedConnection } from "./types";

const gate: SerializedConnection = {
  sourceId: "sequencer",
  sourceNode: "gate",
  destId: "osc-1",
  destInput: "gate",
};
const random: SerializedConnection = {
  sourceId: "random",
  sourceNode: "output",
  destId: "osc-1",
  destInput: "input",
};
const mutedPatch: Patch = {
  name: "Muted",
  patchID: 1,
  modules: {
    speaker: { isMuted: true },
    sequencer: {
      version: 2,
      bpm: 97,
      tracks: { "osc-1": { muted: true }, "osc-2": { muted: true } },
    },
  },
  connections: [gate],
};
const randomPatch: Patch = { ...mutedPatch, name: "Random patch", connections: [random] };
const emptyPatch: Patch = { name: "Empty", patchID: 2, modules: {}, connections: [] };

function deferredFile() {
  let resolve: ((text: string) => void) | undefined;
  let reject: ((error: Error) => void) | undefined;
  const promise = new Promise<string>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return {
    promise,
    resolve: (text: string) => resolve?.(text),
    reject: (error: Error) => reject?.(error),
  };
}

function setup() {
  vi.useFakeTimers();
  // Node lacks Web Audio; use real cable decisions and transport with inert audio ports.
  vi.stubGlobal("AudioContext", class {});
  vi.stubGlobal(
    "GainNode",
    class {
      gain = {};
      connect() {}
      disconnect() {}
    },
  );
  const node = new GainNode(new AudioContext());
  const events: string[] = [];
  const transport = createSequencerTransport({
    now: () => 0,
    isRunning: () => true,
    resume: vi.fn(),
  });
  const cables = createPatchConnections();
  const rack = (id: string, type: AudioModuleRegistryItem["type"]): AudioModuleRegistryItem => ({
    id,
    type,
    inputs: {},
    outputs: {},
    params: {},
    getState: () => ({}),
    setState: (settings) => events.push(`${id}:${JSON.stringify(settings)}`),
  });
  const randomModule = rack("random", "Random");
  const modules: Record<string, AudioModuleRegistryItem> = {
    [ADSR_ID]: rack(ADSR_ID, "ADSR"),
    [REVERB_ID]: rack(REVERB_ID, "Reverb"),
    [RING_MOD_ID]: rack(RING_MOD_ID, "RingMod"),
    speaker: rack("speaker", "AudioOut"),
    random: randomModule,
    "osc-1": {
      ...rack("osc-1", "Oscillator"),
      inputs: { input: node },
      sequencePorts: {
        kind: "oscillator",
        pitch: node.gain,
        knobGain: node.gain,
        gate: node.gain,
        suppress: vi.fn(),
      },
    },
    "osc-2": {
      ...rack("osc-2", "Oscillator"),
      sequencePorts: {
        kind: "oscillator",
        pitch: node.gain,
        knobGain: node.gain,
        gate: node.gain,
        suppress: vi.fn(),
      },
    },
    sequencer: {
      ...rack("sequencer", "Sequencer"),
      sequencePorts: {
        kind: "source",
        connect({ id }) {
          if (id === "osc-2") throw new Error("Audio attachment failed after preflight");
          transport.attach(id);
          return () => transport.detach(id);
        },
        connectEnvelopeGate: vi.fn(() => vi.fn()),
      },
    },
  };
  const connect = ({ sourceId, sourceNode, destId, destInput }: SerializedConnection) =>
    cables.connect({
      sourceModule: modules[sourceId],
      sourceNodeName: sourceNode,
      destModule: modules[destId],
      destInputName: destInput,
    });
  const publishMessage = vi.fn<(message: string | null) => void>();
  const releaseOutput = vi.fn(() => events.push("release"));
  const lifecycle = createPatchLoadLifecycle({
    publishMessage,
    sequencer: {
      stop() {
        events.push("stop");
        transport.stop();
      },
      load(patterns) {
        events.push("patterns");
        transport.load(patterns);
      },
    },
    clearConnections() {
      events.push("clear");
      cables.clear();
    },
    connectCable(cable) {
      const added = connect(cable);
      events.push(`cable:${cable.destId}:${added}`);
      return added;
    },
    publishConnections: () => events.push("publish"),
  });
  const updateReadiness = (randomWorklet: RandomWorklet["kind"], livePorts = false) => {
    randomModule.outputs = livePorts ? { output: node } : {};
    lifecycle.updateReadiness({ modules, randomWorklet });
  };
  updateReadiness("loading");
  return {
    lifecycle,
    updateReadiness,
    publishMessage,
    releaseOutput,
    cables,
    connect,
    transport,
    events,
  };
}

afterEach(() => {
  try {
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it("stops and sets mute before the 50 ms cable restore, then loads only attached tracks before releasing output", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { lifecycle, releaseOutput, connect, transport, events } = setup();
  expect(connect(gate)).toBe(true);
  transport.play();
  expect(transport.getSnapshot().transport.kind).toBe("playing");

  lifecycle.requestPatch({
    patch: { ...mutedPatch, connections: [gate, { ...gate, destId: "osc-2" }] },
    releaseOutput,
  });
  const settings = [
    "stop",
    "clear",
    'speaker:{"isMuted":true}',
    `${RING_MOD_ID}:{}`,
    `${ADSR_ID}:{}`,
    `${REVERB_ID}:{}`,
  ];
  vi.advanceTimersByTime(49);
  expect(events).toEqual(settings);
  expect(transport.getSnapshot()).toMatchObject({ transport: { kind: "stopped" }, tracks: [] });

  vi.advanceTimersByTime(1);
  expect(events).toEqual([
    ...settings,
    "cable:osc-1:true",
    "cable:osc-2:false",
    "patterns",
    "publish",
    "release",
  ]);
  const { transport: state, bpm, tracks } = transport.getSnapshot();
  expect(state.kind).toBe("stopped");
  expect(bpm).toBe(97);
  expect(tracks).toMatchObject([{ id: "osc-1", pattern: { muted: true } }]);
});

it.each(["resolve", "reject"])("ignores a stale file read that later %ss", async (result) => {
  const { lifecycle, updateReadiness, events, publishMessage, cables } = setup();
  const file = deferredFile();
  lifecycle.requestPatch({ patch: randomPatch });
  const importing = lifecycle.importPatch(() => file.promise);
  updateReadiness("ready", true);
  expect(publishMessage).toHaveBeenLastCalledWith("Reading patch file…");
  expect(events).toEqual([]);

  lifecycle.requestPatch({ patch: mutedPatch });
  vi.advanceTimersByTime(50);
  const installed = [...events];
  const messages = publishMessage.mock.calls.length;
  if (result === "resolve") file.resolve(JSON.stringify(emptyPatch));
  else file.reject(new Error("stale read"));
  await importing;
  expect(events).toEqual(installed);
  expect(publishMessage).toHaveBeenCalledTimes(messages);
  expect(cables.getConnections()).toMatchObject([{ sourceModuleId: "sequencer" }]);
});

it.each(["file first", "restore first"])(
  "keeps the guard with an overlapping accepted restore and bad import (%s)",
  async (order) => {
    const { lifecycle, releaseOutput, publishMessage, cables } = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const file = deferredFile();
    lifecycle.requestPatch({ patch: mutedPatch, releaseOutput });
    const importing = lifecycle.importPatch(() => file.promise);
    const rejectImport = async () => {
      file.resolve("{not-json");
      await importing;
      expect(publishMessage).toHaveBeenLastCalledWith(expect.stringContaining("Could not import"));
    };
    if (order === "file first") await rejectImport();
    else vi.advanceTimersByTime(50);
    expect(releaseOutput).not.toHaveBeenCalled();

    if (order === "file first") vi.advanceTimersByTime(50);
    else {
      expect(cables.getConnections()).toHaveLength(1);
      await rejectImport();
    }
    expect(cables.getConnections()).toMatchObject([{ sourceModuleId: "sequencer" }]);
    expect(releaseOutput).toHaveBeenCalledOnce();
  },
);

it("keeps the guard through the earlier restore and the newer import's readiness wait and restore", async () => {
  const { lifecycle, updateReadiness, releaseOutput, publishMessage, cables } = setup();
  lifecycle.requestPatch({ patch: mutedPatch, releaseOutput });
  await lifecycle.importPatch(async () => JSON.stringify(randomPatch));
  vi.advanceTimersByTime(50);
  expect(cables.getConnections()).toMatchObject([{ sourceModuleId: "sequencer" }]);
  expect(publishMessage).toHaveBeenLastCalledWith(expect.stringContaining("Waiting to load"));
  expect(releaseOutput).not.toHaveBeenCalled();

  updateReadiness("ready");
  expect(cables.getConnections()).toMatchObject([{ sourceModuleId: "sequencer" }]);
  updateReadiness("ready", true);
  expect(cables.getConnections()).toHaveLength(0);
  expect(releaseOutput).not.toHaveBeenCalled();
  vi.advanceTimersByTime(50);
  expect(cables.getConnections()).toMatchObject([{ sourceModuleId: "random" }]);
  expect(releaseOutput).toHaveBeenCalledOnce();
});

it("doesn't change a running graph during file read, Random readiness wait, or readiness failure", async () => {
  const { lifecycle, updateReadiness, connect, cables, transport, events, publishMessage } =
    setup();
  expect(connect(gate)).toBe(true);
  transport.play();
  const before = transport.getSnapshot();
  const beforeCables = cables.getConnections();
  const file = deferredFile();
  const importing = lifecycle.importPatch(() => file.promise);
  expect(events).toEqual([]);
  file.resolve(JSON.stringify(randomPatch));
  await importing;
  expect(publishMessage).toHaveBeenLastCalledWith(expect.stringContaining("Waiting to load"));
  expect(events).toEqual([]);
  updateReadiness("failed");
  expect(publishMessage).toHaveBeenLastCalledWith(
    expect.stringContaining("Random audio is unavailable"),
  );
  updateReadiness("ready", true);
  expect(events).toEqual([]);
  expect(transport.getSnapshot()).toBe(before);
  expect(cables.getConnections()).toEqual(beforeCables);
});

it("releases a guarded startup on readiness failure without replacing the old graph", () => {
  const { lifecycle, releaseOutput, updateReadiness, connect, cables, events } = setup();
  expect(connect(gate)).toBe(true);
  lifecycle.requestPatch({ patch: randomPatch, releaseOutput });
  expect(events).toEqual([]);
  updateReadiness("failed");
  expect(events).toEqual(["release"]);
  expect(cables.getConnections()).toMatchObject([{ sourceModuleId: "sequencer" }]);
});

it("cancels the earlier restore only when a replacement is accepted, even without cables", () => {
  const { lifecycle, releaseOutput, events } = setup();
  lifecycle.requestPatch({ patch: mutedPatch, releaseOutput });
  lifecycle.requestPatch({ patch: emptyPatch });
  expect(events.slice(-2)).toEqual(["patterns", "release"]);
  const installed = [...events];
  vi.advanceTimersByTime(50);
  expect(events).toEqual(installed);
});

it.each(["reading", "waiting"])(
  "invalidates an accepted restore and a %s request at reset",
  async (pending) => {
    const { lifecycle, releaseOutput, updateReadiness, connect, cables, events, publishMessage } =
      setup();
    const file = deferredFile();
    lifecycle.requestPatch({ patch: mutedPatch, releaseOutput });
    const importing = lifecycle.importPatch(() => file.promise);
    if (pending === "waiting") {
      file.resolve(JSON.stringify(randomPatch));
      await importing;
    }
    expect(connect(gate)).toBe(true);

    lifecycle.resetConnections();
    expect(events.slice(-2)).toEqual(["clear", "release"]);
    const reset = [...events];
    if (pending === "reading") file.resolve(JSON.stringify(randomPatch));
    await importing;
    updateReadiness("ready", true);
    vi.advanceTimersByTime(50);
    expect(publishMessage).toHaveBeenLastCalledWith(null);
    expect(cables.getConnections()).toHaveLength(0);
    expect(events).toEqual(reset);
  },
);
