import { afterEach, expect, it, vi } from "vite-plus/test";
import melodyAndDrone from "../data/presets/Melody + Drone.json";
import { ADSR_ENVELOPE_OUT, ADSR_GATE_IN, ADSR_ID, AMP_ENVELOPE_IN } from "./adsr";
import {
  discoverPatchDestinations,
  discoverPatchSources,
  hasSequencePitch,
  inspectCable,
} from "./cableRules";
import { createPatchConnections } from "./patching";
import { parsePatch } from "./parsePatch";
import { preparePatchLoad } from "./patchLoad";
import { createSequencerRouting } from "./sequencerAudio";
import { makeNote, parsePattern } from "./sequencerPattern";
import { createSequencerTransport } from "./sequencerTransport";
import type { AudioModuleRegistryItem, SerializedConnection } from "./types";

// Node does not provide a Web Audio graph. Record node/param calls for the routing tests.
class TestGainNode {
  readonly context: Pick<BaseAudioContext, "sampleRate">;
  gain = { value: 1 };
  offset = { value: 1, setValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() };
  start = vi.fn();
  stop = vi.fn();
  onConnect = vi.fn();
  onDisconnect = vi.fn();
  connect = this.onConnect;
  disconnect = this.onDisconnect;

  constructor(context: Pick<BaseAudioContext, "sampleRate">) {
    this.context = context;
  }
}

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const createIIRFilter = vi.fn(() => new TestGainNode(context));
  const createConstantSource = vi.fn(() => new TestGainNode(context));
  vi.stubGlobal("GainNode", TestGainNode);
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      sampleRate = 48000;
      createIIRFilter = createIIRFilter;
      createConstantSource = createConstantSource;
    },
  );
  const context = new OfflineAudioContext(1, 48000, 48000);
  const makeModule = (id: string, type: AudioModuleRegistryItem["type"]) => {
    const node = new GainNode(context);
    if (!(node instanceof TestGainNode)) throw new Error("Missing Web Audio test double");
    const module: AudioModuleRegistryItem = {
      id,
      type,
      inputs: { input: node },
      outputs: { output: node },
      params: {
        gain: node.gain,
        level: node.gain,
        volume: node.gain,
        pitch: node.gain,
        cutoff: node.gain,
      },
      getState: () => ({}),
      setState: vi.fn(),
    };
    return { module, node };
  };
  const cables = createPatchConnections();
  const connect = (
    sourceModule: AudioModuleRegistryItem,
    destModule: AudioModuleRegistryItem,
    destInputName: string,
  ) => cables.connect({ sourceModule, sourceNodeName: "output", destModule, destInputName });

  return { cables, connect, createIIRFilter, createConstantSource, makeModule, context };
}

it.each([
  { sourceType: "LFO", destType: "Oscillator", port: "pitch" },
  { sourceType: "LFO", destType: "Amp", port: "input" },
  { sourceType: "LFO", destType: "Filter", port: "cutoff" },
  { sourceType: "Random", destType: "Oscillator", port: "level" },
  { sourceType: "Oscillator", destType: "Amp", port: "gain" },
] satisfies {
  sourceType: AudioModuleRegistryItem["type"];
  destType: AudioModuleRegistryItem["type"];
  port: string;
}[])("leaves $sourceType → $destType $port direct", ({ sourceType, destType, port }) => {
  const { cables, connect, createIIRFilter, makeModule } = setup();
  const source = makeModule("source", sourceType);
  const dest = makeModule("dest", destType);

  expect(connect(source.module, dest.module, port)).toBe(true);
  const endpoint = port === "input" ? dest.node : dest.node.gain;
  expect(source.node.onConnect).toHaveBeenCalledExactlyOnceWith(endpoint);
  expect(createIIRFilter).not.toHaveBeenCalled();

  cables.clear();
  expect(source.node.onDisconnect).toHaveBeenCalledExactlyOnceWith(endpoint);
});

it.each([
  { destType: "Oscillator", port: "level" },
  { destType: "Amp", port: "gain" },
  { destType: "AudioOut", port: "volume" },
] satisfies { destType: AudioModuleRegistryItem["type"]; port: string }[])(
  "smooths LFO → $destType $port without changing the intrinsic gain",
  ({ destType, port }) => {
    const { cables, connect, createIIRFilter, makeModule } = setup();
    const source = makeModule("lfo", "LFO");
    const dest = makeModule("dest", destType);
    dest.node.gain.value = 0.4;

    expect(connect(source.module, dest.module, port)).toBe(true);
    expect(connect(source.module, dest.module, port)).toBe(false);
    expect(createIIRFilter).toHaveBeenCalledTimes(1);
    const smoother = createIIRFilter.mock.results[0].value;
    expect(source.node.onConnect).toHaveBeenCalledExactlyOnceWith(smoother);
    expect(smoother.connect).toHaveBeenCalledExactlyOnceWith(dest.node.gain);
    expect(dest.node.gain.value).toBe(0.4);

    const [connection] = cables.getConnections();
    expect(cables.disconnect(connection.id)).toBe(true);
    expect(cables.disconnect(connection.id)).toBe(false);
    expect(source.node.onDisconnect).toHaveBeenCalledExactlyOnceWith(smoother);
    expect(smoother.disconnect).toHaveBeenCalledExactlyOnceWith();
  },
);

it("detaches only the selected cable and clears remaining routes for a fresh patch", () => {
  const { cables, connect, createIIRFilter, makeModule } = setup();
  const lfo1 = makeModule("lfo-1", "LFO");
  const lfo2 = makeModule("lfo-2", "LFO");
  const osc = makeModule("osc", "Oscillator");
  const amp = makeModule("amp", "Amp");

  connect(lfo1.module, osc.module, "level");
  connect(lfo1.module, amp.module, "gain");
  connect(lfo2.module, osc.module, "level");
  connect(lfo1.module, osc.module, "pitch");
  const [oscLevel, ampGain, otherLevel, pitch] = cables.getConnections();
  const [firstSmoother, ampSmoother, otherSmoother] = createIIRFilter.mock.results.map(
    ({ value }) => value,
  );

  cables.disconnect(oscLevel.id);
  expect(cables.getConnections()).toEqual([ampGain, otherLevel, pitch]);
  expect(lfo1.node.onDisconnect).toHaveBeenCalledExactlyOnceWith(firstSmoother);
  expect(ampSmoother.disconnect).not.toHaveBeenCalled();
  expect(lfo2.node.onDisconnect).not.toHaveBeenCalled();

  cables.removeModule("amp");
  expect(cables.getConnections()).toEqual([otherLevel, pitch]);
  expect(lfo1.node.onDisconnect).toHaveBeenNthCalledWith(2, ampSmoother);
  expect(ampSmoother.disconnect).toHaveBeenCalledExactlyOnceWith();

  cables.clear();
  expect(cables.getConnections()).toEqual([]);
  expect(lfo1.node.onDisconnect).toHaveBeenNthCalledWith(3, osc.node.gain);
  expect(lfo2.node.onDisconnect).toHaveBeenCalledExactlyOnceWith(otherSmoother);
  expect(otherSmoother.disconnect).toHaveBeenCalledExactlyOnceWith();

  expect(connect(lfo1.module, osc.module, "level")).toBe(true);
  expect(createIIRFilter).toHaveBeenCalledTimes(4);
  expect(cables.getConnections()).toEqual([oscLevel]);
  cables.clear();
});

it("detaches the smoother when unregistering a source already disconnected by module cleanup", () => {
  const { cables, connect, createIIRFilter, makeModule } = setup();
  const source = makeModule("lfo", "LFO");
  const dest = makeModule("amp", "Amp");
  connect(source.module, dest.module, "gain");
  source.node.onDisconnect.mockImplementation(() => {
    throw new DOMException("Already detached", "InvalidAccessError");
  });

  expect(cables.removeModule("lfo")).toBe(true);
  expect(createIIRFilter.mock.results[0].value.disconnect).toHaveBeenCalledExactlyOnceWith();
  expect(cables.getConnections()).toEqual([]);
});

it("routes independent voices, removes only the last cable's track, and keeps other routes intact", () => {
  const { cables, connect, context, makeModule, createConstantSource, createIIRFilter } = setup();
  const { module: sequencer } = makeModule("sequencer", "Sequencer");
  const transport = createSequencerTransport({
    now: () => 0,
    isRunning: () => true,
    resume: vi.fn(),
  });
  const makeOsc = (id: string) => {
    const voice = makeModule(id, "Oscillator");
    const ports = {
      kind: "oscillator",
      pitch: voice.node.gain,
      knobGain: new GainNode(context).gain,
      gate: new GainNode(context).gain,
      suppress: vi.fn(),
    } satisfies NonNullable<AudioModuleRegistryItem["sequencePorts"]>;
    voice.module.sequencePorts = ports;
    return { ...voice, ports };
  };
  const osc1 = makeOsc("osc-1");
  const osc2 = makeOsc("osc-2");
  const drone = makeOsc("osc-3");
  const { module: lfo, node: fm } = makeModule("lfo", "LFO");
  const { module: amp } = makeModule("amp", "Amp");
  sequencer.sequencePorts = createSequencerRouting(context, transport);
  const patch = (
    sourceNodeName: string,
    destModule: AudioModuleRegistryItem,
    destInputName: string,
  ) => cables.connect({ sourceModule: sequencer, sourceNodeName, destModule, destInputName });

  expect(patch("pitch", osc1.module, "pitch")).toBe(false);
  expect(patch("pitch", osc1.module, "gate")).toBe(false);
  expect(patch("gate", osc1.module, "sequencePitch")).toBe(false);
  expect(patch("gate", amp, "gain")).toBe(false);
  expect(patch("output", osc1.module, "sequencePitch")).toBe(false);
  expect(connect(lfo, osc1.module, "gate")).toBe(false);
  expect(connect(lfo, osc1.module, "sequencePitch")).toBe(false);
  expect(cables.getConnections()).toEqual([]);

  expect(patch("pitch", osc1.module, "sequencePitch")).toBe(true);
  expect(patch("pitch", osc1.module, "sequencePitch")).toBe(false);
  expect(patch("pitch", osc2.module, "sequencePitch")).toBe(true);
  expect(osc1.ports.gate.value).toBe(1);
  expect(patch("gate", osc2.module, "gate")).toBe(true);
  expect(patch("gate", drone.module, "gate")).toBe(true);
  expect(drone.ports.gate.value).toBe(0);
  expect(drone.ports.knobGain.value).toBe(1);
  expect(osc2.ports.gate.value).toBe(0);
  const [pitch1Signal, knob1Signal, , pitch2Signal, knob2Signal] =
    createConstantSource.mock.results.map(({ value }) => value);
  const [, gate2Signal, gate3Signal] = createIIRFilter.mock.results.map(({ value }) => value);
  expect(pitch1Signal.onConnect).toHaveBeenCalledExactlyOnceWith(osc1.ports.pitch);
  expect(knob1Signal.onConnect).toHaveBeenCalledExactlyOnceWith(osc1.ports.knobGain);
  expect(pitch2Signal.onConnect).toHaveBeenCalledExactlyOnceWith(osc2.ports.pitch);
  expect(knob2Signal.onConnect).toHaveBeenCalledExactlyOnceWith(osc2.ports.knobGain);
  expect(gate2Signal.onConnect).toHaveBeenCalledExactlyOnceWith(osc2.ports.gate);
  expect(gate3Signal.onConnect).toHaveBeenCalledExactlyOnceWith(drone.ports.gate);
  expect(hasSequencePitch(cables.getConnections(), osc2.module.id)).toBe(true);
  expect(hasSequencePitch(cables.getConnections(), drone.module.id)).toBe(false);
  expect(connect(lfo, osc2.module, "pitch")).toBe(true);
  expect(fm.onConnect).toHaveBeenCalledExactlyOnceWith(osc2.ports.pitch);

  const [pitch1, pitch2, gate2] = cables.getConnections();
  transport.updatePattern("osc-2", (pattern) => ({ ...pattern, muted: true }));
  cables.disconnect(pitch1.id);
  expect(pitch1Signal.onDisconnect).toHaveBeenNthCalledWith(1, osc1.ports.pitch);
  expect(knob1Signal.onDisconnect).toHaveBeenNthCalledWith(1, osc1.ports.knobGain);
  expect(pitch1Signal.stop).toHaveBeenCalledOnce();
  cables.disconnect(gate2.id);
  expect(gate2Signal.onDisconnect).toHaveBeenCalledExactlyOnceWith(osc2.ports.gate);
  expect(transport.getSnapshot().tracks.find(({ id }) => id === "osc-2")?.pattern.muted).toBe(true);
  expect(fm.onDisconnect).not.toHaveBeenCalled();
  expect(osc2.ports.gate.value).toBe(1);
  expect(drone.ports.gate.value).toBe(0);
  cables.disconnect(pitch2.id);
  expect(patch("gate", osc2.module, "gate")).toBe(true);
  expect(transport.getSnapshot().tracks.find(({ id }) => id === "osc-2")?.pattern.muted).toBe(
    false,
  );
  cables.clear();
  expect(drone.ports.gate.value).toBe(1);
  expect(transport.getSnapshot().tracks).toEqual([]);
});

it("adds and removes a direct voice route without restarting the track patched to ADSR", () => {
  const { cables, context, createConstantSource, makeModule } = setup();
  let now = 0;
  const transport = createSequencerTransport({
    now: () => now,
    isRunning: () => true,
    resume: vi.fn(),
  });
  const { module: sequencer } = makeModule("sequencer", "Sequencer");
  sequencer.sequencePorts = createSequencerRouting(context, transport);
  const { module: adsr } = makeModule(ADSR_ID, "ADSR");
  const planGates = vi.fn();
  adsr.envelopeGateInput = { planGates };
  const { module: oscillator, node } = makeModule("osc-2", "Oscillator");
  oscillator.sequencePorts = {
    kind: "oscillator",
    pitch: node.gain,
    knobGain: node.gain,
    gate: node.gain,
    suppress: vi.fn(),
  };
  const patch = (
    sourceNodeName: string,
    destModule: AudioModuleRegistryItem,
    destInputName: string,
  ) => cables.connect({ sourceModule: sequencer, sourceNodeName, destModule, destInputName });

  expect(patch("gate-osc-2", adsr, ADSR_GATE_IN)).toBe(true);
  expect(createConstantSource).not.toHaveBeenCalled();
  const note = makeNote({ name: "A", octave: 4 });
  const pattern = parsePattern({ steps: [note], loopLength: 1 });
  transport.updatePattern("osc-2", () => pattern);
  transport.play();
  now = 0.05;
  transport.tick();
  expect(patch("pitch", oscillator, "sequencePitch")).toBe(true);
  const [pitchSignal] = createConstantSource.mock.results.map(({ value }) => value);
  expect(pitchSignal.offset.setValueAtTime).toHaveBeenCalledWith(440, now);
  expect(transport.getSnapshot().tracks[0]).toMatchObject({ pattern, playhead: 0 });
  const [gate, pitch] = cables.getConnections();
  cables.disconnect(pitch.id);
  expect(transport.getSnapshot().tracks[0]).toMatchObject({ pattern, playhead: 0 });
  expect(planGates).toHaveBeenLastCalledWith([{ start: 0.01, end: expect.closeTo(0.235) }], now);
  cables.disconnect(gate.id);
  expect(planGates).toHaveBeenLastCalledWith([], now);
  expect(transport.getSnapshot()).toMatchObject({ tracks: [], transport: { kind: "stopped" } });
});

it("only connects LFO and Random output to an unoccupied enum port", () => {
  const { cables, connect, makeModule } = setup();
  const { module: osc } = makeModule("osc-1", "Oscillator");
  const detach = vi.fn();
  const attach = vi.fn(() => detach);
  osc.enumDestination = { connect: attach };
  for (const type of [
    "Oscillator",
    "Sequencer",
    "Delay",
    "Filter",
    "Amp",
    "AudioOut",
    "Distortion",
  ] satisfies AudioModuleRegistryItem["type"][]) {
    const { module } = makeModule(type, type);
    expect(connect(module, osc, "shape")).toBe(false);
  }
  const { module: lfo, node } = makeModule("lfo-1", "LFO");
  const { module: random, node: randomNode } = makeModule("random", "Random");
  lfo.outputs.other = node;
  const route = {
    sourceModule: lfo,
    sourceNodeName: "other",
    destModule: osc,
    destInputName: "shape",
  };
  expect(cables.connect(route)).toBe(false);
  expect(connect(lfo, osc, "shape")).toBe(true);
  expect(connect(lfo, osc, "shape")).toBe(false);
  expect(connect(random, osc, "shape")).toBe(false);
  expect(attach).toHaveBeenCalledExactlyOnceWith(node);
  expect(node.onConnect).not.toHaveBeenCalled();
  expect(cables.getConnections()[0].isParam).toBe(false);
  cables.removeModule(lfo.id);
  expect(detach).toHaveBeenCalledOnce();
  expect(connect(random, osc, "shape")).toBe(true);
  expect(attach).toHaveBeenLastCalledWith(randomNode);
  cables.clear();
  expect(detach).toHaveBeenCalledTimes(2);
});

it("allows LFO Shape chains, but rejects self-patches and closing a cycle", () => {
  const { cables, connect, makeModule } = setup();
  const lfo = (id: string) => ({
    ...makeModule(id, "LFO").module,
    enumDestination: { connect: vi.fn(() => vi.fn()) },
  });
  const a = lfo("lfo-1");
  const b = lfo("lfo-2");
  const c = lfo("lfo-3");
  const shapeError = (sourceModule: AudioModuleRegistryItem, destModule: AudioModuleRegistryItem) =>
    inspectCable(
      { sourceModule, sourceNodeName: "output", destModule, destInputName: "shape" },
      cables.getConnections(),
    );
  expect(shapeError(a, a)).toEqual({ kind: "rejected", reason: "loop" });
  expect(connect(a, a, "shape")).toBe(false);
  expect(connect(a, b, "shape")).toBe(true);
  expect(connect(b, c, "shape")).toBe(true);
  expect(shapeError(c, a)).toEqual({ kind: "rejected", reason: "loop" });
  expect(connect(c, a, "shape")).toBe(false);
  cables.disconnect(cables.getConnections()[0].id);
  expect(connect(c, a, "shape")).toBe(true);
  cables.clear();
});

it("round-trips the manual fallback and prefilters invalid enum routes without waiting for rejected Random cables", () => {
  const { makeModule } = setup();
  const port = { connect: vi.fn(() => vi.fn()) };
  const { module: osc } = makeModule("osc-1", "Oscillator");
  const { module: a } = makeModule("lfo-1", "LFO");
  const { module: b } = makeModule("lfo-2", "LFO");
  const { module: filter } = makeModule("filter-1", "Filter");
  const { module: amp } = makeModule("amp", "Amp");
  const { module: random } = makeModule("random", "Random");
  for (const mod of [osc, a, b, filter]) mod.enumDestination = port;
  random.outputs = {}; // registered, but hasn't received its worklet node
  const modules = Object.fromEntries([osc, a, b, filter, amp, random].map((mod) => [mod.id, mod]));
  const output = (sourceId: string, destId: string, destInput: string) => ({
    sourceId,
    sourceNode: "output",
    destId,
    destInput,
  });
  const audio = output("osc-1", "amp", "input");
  const shape = output("lfo-1", "lfo-2", "shape");
  const filterType = output("random", "filter-1", "type");
  const patch = parsePatch(
    JSON.parse(
      JSON.stringify({
        name: "Enum routes",
        patchID: 1,
        modules: { "lfo-2": { type: "triangle" }, "filter-1": { type: "highpass" } },
        connections: [
          audio,
          shape,
          output("lfo-2", "lfo-1", "shape"),
          output("osc-1", "filter-1", "type"),
          output("random", "lfo-2", "shape"),
        ],
      }),
    ),
  );
  if (!patch) throw new Error("Patch did not round-trip");
  expect(patch.modules).toEqual({
    "lfo-2": { type: "triangle" },
    "filter-1": { type: "highpass" },
  });
  expect(preparePatchLoad(patch, modules)).toEqual({
    kind: "prepared",
    connections: [audio, shape],
    randomAudio: "unused",
  });
  expect(
    preparePatchLoad({ ...patch, connections: [...patch.connections, filterType] }, modules),
  ).toEqual({
    kind: "prepared",
    connections: [audio, shape, filterType],
    randomAudio: "dormant",
  });
  expect(port.connect).not.toHaveBeenCalled();
});

function makeSpecialRack(makeModule: ReturnType<typeof setup>["makeModule"]) {
  const { module: osc, node: oscNode } = makeModule("osc-1", "Oscillator");
  osc.sequencePorts = {
    kind: "oscillator",
    pitch: oscNode.gain,
    knobGain: oscNode.gain,
    gate: oscNode.gain,
    suppress: vi.fn(),
  };
  const { module: sequencer } = makeModule("sequencer", "Sequencer");
  sequencer.sequencePorts = {
    kind: "source",
    connect: vi.fn(() => vi.fn()),
    connectEnvelopeGate: vi.fn(() => vi.fn()),
  };
  const { module: adsr } = makeModule(ADSR_ID, "ADSR");
  adsr.envelopeOutput = { connect: vi.fn(() => vi.fn()) };
  adsr.envelopeGateInput = { planGates: vi.fn() };
  const { module: amp, node: ampNode } = makeModule("amp", "Amp");
  amp.envelopeInput = ampNode.gain;
  const { module: a } = makeModule("lfo-1", "LFO");
  const { module: b } = makeModule("lfo-2", "LFO");
  const { module: filter } = makeModule("filter-1", "Filter");
  for (const module of [osc, a, b, filter])
    module.enumDestination = { connect: vi.fn(() => vi.fn()) };
  const { module: ring, node: ringNode } = makeModule("ring-mod", "RingMod");
  ring.inputs.mod = ringNode;
  ring.ringMod = { connectModulator: vi.fn(() => vi.fn()) };
  const { module: random, node: randomNode } = makeModule("random", "Random");
  random.inputs = {};
  random.params = {};
  random.outputs = {};
  const modules = Object.fromEntries(
    [osc, sequencer, adsr, amp, a, b, filter, ring, random].map((mod) => [mod.id, mod]),
  );
  return { modules, random, randomNode };
}

const wire = (
  sourceId: string,
  sourceNode: string,
  destId: string,
  destInput: string,
): SerializedConnection => ({ sourceId, sourceNode, destId, destInput });
const signal = (sourceId: string, destId: string, destInput: string) =>
  wire(sourceId, "output", destId, destInput);
const shape = signal("lfo-1", "lfo-2", "shape");

it.each([
  { name: "audio input", route: signal("osc-1", "amp", "input"), menu: true, result: "ready" },
  {
    name: "unknown input",
    route: signal("osc-1", "amp", "constructor"),
    menu: false,
    result: "incompatible",
  },
  { name: "enum Type", route: signal("lfo-1", "filter-1", "type"), menu: true, result: "ready" },
  {
    name: "unsupported enum source",
    route: signal("osc-1", "filter-1", "type"),
    menu: true,
    result: "unsupported-source",
  },
  {
    name: "cyclic LFO Shape",
    route: signal("lfo-2", "lfo-1", "shape"),
    prior: [shape],
    menu: true,
    result: "loop",
  },
  {
    name: "occupied LFO Shape",
    route: signal("lfo-2", "lfo-2", "shape"),
    prior: [shape],
    menu: true,
    result: "occupied",
  },
  { name: "self LFO Shape", route: signal("lfo-1", "lfo-1", "shape"), menu: true, result: "loop" },
  {
    name: "dormant Random to enum",
    route: signal("random", "filter-1", "type"),
    sourceHidden: true,
    menu: false,
    result: "dormant",
  },
  {
    name: "dormant Random to occupied enum",
    route: signal("random", "lfo-2", "shape"),
    prior: [shape],
    sourceHidden: true,
    menu: false,
    result: "occupied",
  },
  {
    name: "unknown Random output to enum",
    route: wire("random", "unknown", "filter-1", "type"),
    sourceHidden: true,
    menu: false,
    result: "unsupported-source",
  },
  {
    name: "dormant Random Rate",
    route: signal("lfo-1", "random", "rate"),
    menu: false,
    result: "dormant",
  },
  {
    name: "ready Random Level",
    route: signal("lfo-1", "random", "level"),
    randomReady: true,
    menu: true,
    result: "ready",
  },
  {
    name: "ready Random source",
    route: signal("random", "filter-1", "type"),
    randomReady: true,
    menu: true,
    result: "ready",
  },
  {
    name: "Sequencer Pitch",
    route: wire("sequencer", "pitch", "osc-1", "sequencePitch"),
    menu: true,
    result: "ready",
  },
  {
    name: "Sequencer Gate",
    route: wire("sequencer", "gate", "osc-1", "gate"),
    menu: true,
    result: "ready",
  },
  {
    name: "Sequencer Pitch to Gate",
    route: wire("sequencer", "pitch", "osc-1", "gate"),
    menu: false,
    result: "incompatible",
  },
  {
    name: "track gate to Envelope",
    route: wire("sequencer", "gate-osc-1", ADSR_ID, ADSR_GATE_IN),
    menu: true,
    result: "ready",
  },
  {
    name: "voice gate to Envelope",
    route: wire("sequencer", "gate", ADSR_ID, ADSR_GATE_IN),
    menu: false,
    result: "incompatible",
  },
  {
    name: "Envelope to Amp",
    route: wire(ADSR_ID, ADSR_ENVELOPE_OUT, "amp", AMP_ENVELOPE_IN),
    menu: true,
    result: "ready",
  },
  {
    name: "Envelope to ordinary audio",
    route: wire(ADSR_ID, ADSR_ENVELOPE_OUT, "amp", "input"),
    menu: false,
    result: "incompatible",
  },
  {
    name: "Ring Mod audio input",
    route: signal("osc-1", "ring-mod", "input"),
    menu: true,
    result: "ready",
  },
  {
    name: "Ring Mod modulation input",
    route: signal("lfo-1", "ring-mod", "mod"),
    menu: true,
    result: "ready",
  },
] satisfies {
  name: string;
  route: SerializedConnection;
  prior?: SerializedConnection[];
  sourceHidden?: boolean;
  randomReady?: boolean;
  menu: boolean;
  result:
    | "ready"
    | "dormant"
    | Extract<ReturnType<typeof inspectCable>, { kind: "rejected" }>["reason"];
}[])(
  "agrees across menu, preflight, and live attachment: $name",
  ({ route, prior = [], sourceHidden = false, randomReady = false, menu, result }) => {
    const { makeModule, cables } = setup();
    const { modules, random, randomNode } = makeSpecialRack(makeModule);
    if (randomReady) {
      random.outputs = { output: randomNode };
      random.params = { rate: randomNode.gain, level: randomNode.gain };
    }
    const ports = ({ sourceId, sourceNode, destId, destInput }: SerializedConnection) => ({
      sourceModule: modules[sourceId],
      sourceNodeName: sourceNode,
      destModule: modules[destId],
      destInputName: destInput,
    });
    const candidate = ports(route);
    expect(discoverPatchSources(candidate.sourceModule).includes(route.sourceNode)).toBe(
      !sourceHidden,
    );
    expect(
      discoverPatchDestinations(candidate.destModule, {
        module: candidate.sourceModule,
        name: route.sourceNode,
      }).some(({ name }) => name === route.destInput),
    ).toBe(menu);

    const accepted = result === "ready" || result === "dormant";
    expect(
      preparePatchLoad(
        {
          name: "Candidate",
          patchID: 1,
          modules: { sequencer: { version: 2 } },
          connections: [...prior, route],
        },
        modules,
      ),
    ).toEqual({
      kind: "prepared",
      connections: accepted ? [...prior, route] : prior,
      randomAudio: result === "dormant" ? "dormant" : randomReady ? "ready" : "unused",
    });

    for (const previous of prior) expect(cables.connect(ports(previous))).toBe(true);
    expect(inspectCable(candidate, cables.getConnections())).toMatchObject(
      accepted ? { kind: result } : { kind: "rejected", reason: result },
    );
    expect(cables.connect(candidate)).toBe(result === "ready");
    cables.clear();
  },
);

it("reserves an enum destination for the first valid wire even while Random is dormant", () => {
  const { makeModule } = setup();
  const { modules } = makeSpecialRack(makeModule);
  const dormant = signal("random", "lfo-2", "shape");
  expect(
    preparePatchLoad(
      { name: "Dormant first", patchID: 1, modules: {}, connections: [dormant, shape] },
      modules,
    ),
  ).toEqual({
    kind: "prepared",
    connections: [dormant],
    randomAudio: "dormant",
  });
});

it("does not restore v1 Sequencer wires but preserves unrelated wires in order", () => {
  const { makeModule } = setup();
  const { modules } = makeSpecialRack(makeModule);
  for (const id of Object.keys(melodyAndDrone.modules)) {
    if (!Object.hasOwn(modules, id)) modules[id] = makeModule(id, "Oscillator").module;
  }
  const legacy = {
    ...melodyAndDrone,
    modules: { ...melodyAndDrone.modules, sequencer: { bpm: 100 } },
  };
  expect(preparePatchLoad(legacy, modules)).toMatchObject({
    kind: "prepared",
    connections: melodyAndDrone.connections.filter(({ sourceId }) => sourceId !== "sequencer"),
  });
  expect(preparePatchLoad(melodyAndDrone, modules)).toMatchObject({
    kind: "prepared",
    connections: melodyAndDrone.connections,
  });
});
