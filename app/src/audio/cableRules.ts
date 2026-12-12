import { ADSR_ENVELOPE_OUT, ADSR_GATE_IN, AMP_ENVELOPE_IN } from "./adsr";
import {
  isOscillatorId,
  OSCILLATOR_IDS,
  SEQUENCER_ID,
  type OscillatorId,
} from "./sequencerPattern";
import type { AudioModuleRegistryItem, Connection, SequenceOutput } from "./types";

export const RANDOM_ID = "random";
export const RANDOM_OUTPUT = "output";
export const RANDOM_RATE = "rate";
export const RANDOM_LEVEL = "level";
const RANDOM_PARAMS = [RANDOM_RATE, RANDOM_LEVEL];

export const SEQUENCE_PITCH_INPUT = "sequencePitch";
const SEQUENCE_GATE_INPUT = "gate";
const SEQUENCE_PITCH_OUTPUT = "pitch";
const SEQUENCE_GATE_OUTPUT = "gate";

type SequencePort =
  | { name: string; kind: "voice"; output: SequenceOutput }
  | { name: string; kind: "track-gate"; track: OscillatorId };
export const SEQUENCE_OUTPUTS: readonly SequencePort[] = [
  { name: SEQUENCE_PITCH_OUTPUT, kind: "voice", output: SEQUENCE_PITCH_OUTPUT },
  { name: SEQUENCE_GATE_OUTPUT, kind: "voice", output: SEQUENCE_GATE_OUTPUT },
  ...OSCILLATOR_IDS.map((track): SequencePort => ({
    name: `gate-${track}`,
    kind: "track-gate",
    track,
  })),
];

export function getModule(modules: Readonly<Record<string, AudioModuleRegistryItem>>, id: string) {
  return Object.hasOwn(modules, id) ? modules[id] : undefined;
}

function ownPort<T>(ports: Record<string, T>, name: string): T | undefined {
  return Object.hasOwn(ports, name) ? ports[name] : undefined;
}

type SequenceControl = Extract<AudioModuleRegistryItem["sequencePorts"], { kind: "source" }>;
type SourcePort =
  | (SequencePort & { control: SequenceControl })
  | {
      name: string;
      kind: "envelope";
      control: NonNullable<AudioModuleRegistryItem["envelopeOutput"]>;
    }
  | { name: string; kind: "signal"; node: AudioNode | undefined; modulatesEnum: boolean };

function sourcePorts(module: AudioModuleRegistryItem): SourcePort[] {
  if (module.type === "Sequencer") {
    const control = module.sequencePorts;
    return control?.kind === "source" ? SEQUENCE_OUTPUTS.map((port) => ({ ...port, control })) : [];
  }
  if (module.type === "ADSR") {
    return module.envelopeOutput
      ? [{ name: ADSR_ENVELOPE_OUT, kind: "envelope", control: module.envelopeOutput }]
      : [];
  }
  const names = new Set(Object.keys(module.outputs));
  if (module.type === "Random") names.add(RANDOM_OUTPUT);
  return Array.from(names, (name) => ({
    name,
    kind: "signal",
    node: ownPort(module.outputs, name),
    modulatesEnum: (module.type === "LFO" || module.type === "Random") && name === RANDOM_OUTPUT,
  }));
}

type DestinationPort = { name: string } & (
  | { kind: "audio"; input: AudioNode }
  | { kind: "ring-mod"; control: NonNullable<AudioModuleRegistryItem["ringMod"]> }
  | { kind: "param"; param: AudioParam | undefined; smoothAmplitude: boolean }
  | { kind: "enum"; control: NonNullable<AudioModuleRegistryItem["enumDestination"]> }
  | {
      kind: "voice";
      id: OscillatorId;
      output: SequenceOutput;
      control: Extract<AudioModuleRegistryItem["sequencePorts"], { kind: "oscillator" }>;
    }
  | { kind: "envelope-gate"; control: NonNullable<AudioModuleRegistryItem["envelopeGateInput"]> }
  | { kind: "envelope"; param: AudioParam }
);

function destinationPorts(module: AudioModuleRegistryItem) {
  const ports = new Map<string, DestinationPort>();
  const add = (port: DestinationPort) => ports.set(port.name, port);
  const params = new Set(Object.keys(module.params));
  if (module.type === "Random") for (const name of RANDOM_PARAMS) params.add(name);
  for (const [name, input] of Object.entries(module.inputs)) {
    if (params.has(name)) continue;
    if (module.ringMod && name === "mod") add({ name, kind: "ring-mod", control: module.ringMod });
    else if ("connect" in input) add({ name, kind: "audio", input });
  }
  for (const name of params) {
    const smoothAmplitude =
      (module.type === "Oscillator" && name === "level") ||
      (module.type === "Amp" && name === "gain") ||
      (module.type === "AudioOut" && name === "volume");
    add({ name, kind: "param", param: ownPort(module.params, name), smoothAmplitude });
  }
  const { id, sequencePorts, enumDestination, envelopeGateInput, envelopeInput } = module;
  if (module.type === "Oscillator" && sequencePorts?.kind === "oscillator" && isOscillatorId(id)) {
    add({
      name: SEQUENCE_PITCH_INPUT,
      kind: "voice",
      id,
      output: SEQUENCE_PITCH_OUTPUT,
      control: sequencePorts,
    });
    add({
      name: SEQUENCE_GATE_INPUT,
      kind: "voice",
      id,
      output: SEQUENCE_GATE_OUTPUT,
      control: sequencePorts,
    });
  }
  if (enumDestination) {
    if (module.type === "Oscillator" || module.type === "LFO") {
      add({ name: "shape", kind: "enum", control: enumDestination });
    } else if (module.type === "Filter") {
      add({ name: "type", kind: "enum", control: enumDestination });
    }
  }
  if (module.type === "ADSR" && envelopeGateInput)
    add({ name: ADSR_GATE_IN, kind: "envelope-gate", control: envelopeGateInput });
  if (module.type === "Amp" && envelopeInput)
    add({ name: AMP_ENVELOPE_IN, kind: "envelope", param: envelopeInput });
  return ports;
}

export interface CablePorts {
  sourceModule: AudioModuleRegistryItem;
  sourceNodeName: Connection["sourceNodeName"];
  destModule: AudioModuleRegistryItem;
  destInputName: Connection["destInputName"];
}

export function cableEndpoints({
  sourceModule,
  sourceNodeName,
  destModule,
  destInputName,
}: CablePorts) {
  return {
    sourceModuleId: sourceModule.id,
    sourceNodeName,
    destModuleId: destModule.id,
    destInputName,
  };
}

type CableEndpoints = ReturnType<typeof cableEndpoints>;
export type EnumCableRejection = "unsupported-source" | "occupied" | "loop";
export type CableAttachment =
  | { kind: "control" | "signal"; attach: () => () => void }
  | { kind: "audio"; source: AudioNode; input: AudioNode }
  | { kind: "param"; source: AudioNode; param: AudioParam; smooth: boolean };
type CableRoute =
  | { kind: "ready"; attachment: CableAttachment }
  | { kind: "dormant" }
  | { kind: "rejected"; reason: EnumCableRejection | "incompatible" };

function enumRejection(
  { sourceModule, destModule, destInputName }: CablePorts,
  connections: readonly CableEndpoints[],
) {
  if (
    connections.some(
      (cable) => cable.destModuleId === destModule.id && cable.destInputName === destInputName,
    )
  )
    return "occupied";
  if (sourceModule.type !== "LFO" || destModule.type !== "LFO") return;

  // Each LFO Shape input has at most one cable. Walk upstream from the proposed source.
  const visited = new Set([destModule.id]);
  let upstream: string | undefined = sourceModule.id;
  while (upstream !== undefined) {
    if (visited.has(upstream)) return "loop";
    visited.add(upstream);
    upstream = connections.find(
      (cable) => cable.destModuleId === upstream && cable.destInputName === destInputName,
    )?.sourceModuleId;
  }
}

function resolveRoute({
  source,
  dest,
  ports,
  connections,
}: {
  source: SourcePort | undefined;
  dest: DestinationPort | undefined;
  ports: CablePorts;
  connections: readonly CableEndpoints[];
}): CableRoute {
  if (dest?.kind === "enum") {
    if (source?.kind !== "signal" || !source.modulatesEnum)
      return { kind: "rejected", reason: "unsupported-source" };
    const reason = enumRejection(ports, connections);
    if (reason) return { kind: "rejected", reason };
    const node = source.node;
    if (!node) return { kind: "dormant" };
    return {
      kind: "ready",
      attachment: { kind: "signal", attach: () => dest.control.connect(node) },
    };
  }
  if (source?.kind === "voice" && dest?.kind === "voice" && source.output === dest.output) {
    const attach = () =>
      source.control.connect({ id: dest.id, output: dest.output, destination: dest.control });
    return { kind: "ready", attachment: { kind: "control", attach } };
  }
  if (source?.kind === "track-gate" && dest?.kind === "envelope-gate") {
    const attach = () => source.control.connectEnvelopeGate(source.track, dest.control);
    return { kind: "ready", attachment: { kind: "control", attach } };
  }
  if (source?.kind === "envelope" && dest?.kind === "envelope") {
    return {
      kind: "ready",
      attachment: { kind: "control", attach: () => source.control.connect(dest.param) },
    };
  }
  if (source?.kind === "signal") {
    const node = source.node;
    if (dest?.kind === "audio") {
      return node
        ? { kind: "ready", attachment: { kind: "audio", source: node, input: dest.input } }
        : { kind: "dormant" };
    }
    if (dest?.kind === "ring-mod") {
      return node
        ? {
            kind: "ready",
            attachment: { kind: "signal", attach: () => dest.control.connectModulator(node) },
          }
        : { kind: "dormant" };
    }
    if (dest?.kind === "param") {
      return node && dest.param
        ? {
            kind: "ready",
            attachment: {
              kind: "param",
              source: node,
              param: dest.param,
              smooth: dest.smoothAmplitude && ports.sourceModule.type === "LFO",
            },
          }
        : { kind: "dormant" };
    }
  }
  return { kind: "rejected", reason: "incompatible" };
}

export function inspectCable(ports: CablePorts, connections: readonly CableEndpoints[]) {
  const route = resolveRoute({
    source: sourcePorts(ports.sourceModule).find(({ name }) => name === ports.sourceNodeName),
    dest: destinationPorts(ports.destModule).get(ports.destInputName),
    ports,
    connections,
  });
  return route.kind === "ready"
    ? {
        ...route,
        usesRandomAudio: ports.sourceModule.type === "Random" || ports.destModule.type === "Random",
      }
    : route;
}

function isSourceAvailable(port: SourcePort) {
  return port.kind !== "signal" || !!port.node;
}

export function discoverPatchSources(module: AudioModuleRegistryItem) {
  return sourcePorts(module)
    .filter(isSourceAvailable)
    .map(({ name }) => name);
}

type MenuSource = { module: AudioModuleRegistryItem; name: string };
type MenuDestination = { name: string; group: "module" | "parameter"; isEnum: boolean };
export function discoverPatchDestinations(
  destModule: AudioModuleRegistryItem,
  selected: MenuSource | null | undefined,
): MenuDestination[] {
  // undefined: no selection; null: selection disappeared with its module.
  const source =
    selected && sourcePorts(selected.module).find(({ name }) => name === selected.name);
  return Array.from(destinationPorts(destModule).values()).flatMap((dest) => {
    if (dest.kind === "param" && !dest.param) return [];
    if (selected === undefined) {
      if (dest.kind === "voice") return [];
    } else {
      if (!selected || !source || !isSourceAvailable(source)) return [];
      // Leave enum choices visible so Add Patch can explain unsupported, occupied, and cyclic routes.
      if (dest.kind === "enum") {
        if (source.kind === "envelope") return [];
      } else if (
        resolveRoute({
          source,
          dest,
          ports: {
            sourceModule: selected.module,
            sourceNodeName: selected.name,
            destModule,
            destInputName: dest.name,
          },
          connections: [],
        }).kind !== "ready"
      )
        return [];
    }
    return [
      {
        name: dest.name,
        group: dest.kind === "audio" || dest.kind === "ring-mod" ? "module" : "parameter",
        isEnum: dest.kind === "enum",
      },
    ];
  });
}

export function hasSequencePitch(connections: readonly Connection[], oscillatorId: string) {
  return connections.some(
    ({ sourceModuleId, sourceNodeName, destModuleId, destInputName }) =>
      sourceModuleId === SEQUENCER_ID &&
      sourceNodeName === SEQUENCE_PITCH_OUTPUT &&
      destModuleId === oscillatorId &&
      destInputName === SEQUENCE_PITCH_INPUT,
  );
}
