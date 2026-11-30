import { isOscillatorId, SEQUENCER_ID } from "./sequencerPattern";
import type { AudioModuleRegistryItem, Connection } from "./types";

const AMPLITUDE_SMOOTHING_SECONDS = 0.002;

function isAmplitudeParam(module: AudioModuleRegistryItem, name: string) {
  return (
    (module.type === "Oscillator" && name === "level") ||
    (module.type === "Amp" && name === "gain") ||
    (module.type === "AudioOut" && name === "volume")
  );
}

function connectSmoothedAmplitude(source: AudioNode, destination: AudioParam) {
  // Round the modulation edges at audio rate, with unity DC gain and no change to the knob value.
  const blend = -Math.expm1(-1 / (source.context.sampleRate * AMPLITUDE_SMOOTHING_SECONDS));
  const smoother = source.context.createIIRFilter([blend], [1, blend - 1]);
  smoother.connect(destination);
  try {
    source.connect(smoother);
  } catch (err) {
    smoother.disconnect();
    throw err;
  }

  return () => {
    smoother.disconnect();
    source.disconnect(smoother);
  };
}

interface CablePorts {
  sourceModule: AudioModuleRegistryItem;
  sourceNodeName: Connection["sourceNodeName"];
  destModule: AudioModuleRegistryItem;
  destInputName: Connection["destInputName"];
}

export const SEQUENCE_OUTPUTS = { pitch: "Pitch", gate: "Gate" };
export const SEQUENCE_INPUTS = { sequencePitch: "Sequence Pitch", gate: "Gate" };

export function hasSequencePitch(connections: readonly Connection[], oscillatorId: string) {
  return connections.some(
    ({ sourceModuleId, sourceNodeName, destModuleId, destInputName }) =>
      sourceModuleId === SEQUENCER_ID &&
      sourceNodeName === "pitch" &&
      destModuleId === oscillatorId &&
      destInputName === "sequencePitch",
  );
}

function sequenceRoute({ sourceModule, sourceNodeName, destModule, destInputName }: CablePorts) {
  const source = sourceModule.sequencePorts;
  const destination = destModule.sequencePorts;
  const id = destModule.id;
  if (
    sourceModule.type !== "Sequencer" ||
    source?.kind !== "source" ||
    destModule.type !== "Oscillator" ||
    destination?.kind !== "oscillator" ||
    !isOscillatorId(id)
  )
    return;
  if (
    (sourceNodeName === "pitch" && destInputName === "sequencePitch") ||
    (sourceNodeName === "gate" && destInputName === "gate")
  ) {
    return () => source.connect({ id, output: sourceNodeName, destination });
  }
}

export function allowsCable(ports: CablePorts) {
  return ports.sourceModule.type === "Sequencer"
    ? sequenceRoute(ports) !== undefined
    : !Object.hasOwn(SEQUENCE_INPUTS, ports.destInputName);
}

export function createPatchConnections() {
  const cables = new Map<string, { connection: Connection; detach: () => void }>();

  const connect = (ports: CablePorts) => {
    if (!allowsCable(ports)) return false;
    const { sourceModule, sourceNodeName, destModule, destInputName } = ports;
    const id = JSON.stringify([sourceModule.id, sourceNodeName, destModule.id, destInputName]);
    if (cables.has(id)) return false;
    const connection = {
      id,
      sourceModuleId: sourceModule.id,
      sourceNodeName,
      destModuleId: destModule.id,
      destInputName,
    };

    if (sourceModule.type === "Sequencer") {
      try {
        const attach = sequenceRoute(ports);
        if (!attach) return false;
        const detach = attach();
        cables.set(id, { connection: { ...connection, isParam: true }, detach });
        return true;
      } catch (err) {
        console.error("Error making sequence connection:", err);
        return false;
      }
    }

    const source = sourceModule.outputs[sourceNodeName];
    if (!source) {
      console.error(`Source node '${sourceNodeName}' not found in module '${sourceModule.id}'`);
      return false;
    }

    const param = destModule.params[destInputName];
    const input = param ? undefined : destModule.inputs[destInputName];

    try {
      let detach: () => void;
      if (param) {
        if (sourceModule.type === "LFO" && isAmplitudeParam(destModule, destInputName)) {
          detach = connectSmoothedAmplitude(source, param);
        } else {
          source.connect(param);
          detach = () => source.disconnect(param);
        }
      } else if (input && "connect" in input) {
        source.connect(input);
        detach = () => source.disconnect(input);
      } else {
        console.error(
          `Destination input '${destInputName}' not found on module '${destModule.id}'`,
        );
        return false;
      }

      cables.set(id, {
        connection: { ...connection, isParam: !!param },
        detach,
      });
      return true;
    } catch (err) {
      console.error("Error making connection:", err);
      return false;
    }
  };

  const disconnect = (id: string) => {
    const cable = cables.get(id);
    if (!cable) return false;

    cables.delete(id);
    try {
      cable.detach();
    } catch (err) {
      // Module cleanup can already have disconnected the source node's outputs.
      if (!(err instanceof DOMException && err.name === "InvalidAccessError")) {
        console.warn("Error breaking connection:", err);
      }
    }
    return true;
  };

  return {
    connect,
    disconnect,
    getConnections: () => Array.from(cables.values(), ({ connection }) => connection),
    removeModule: (moduleId: string) => {
      const previousSize = cables.size;
      for (const [id, { connection }] of cables) {
        if (connection.sourceModuleId === moduleId || connection.destModuleId === moduleId) {
          disconnect(id);
        }
      }
      return cables.size !== previousSize;
    },
    clear: () => {
      for (const id of cables.keys()) disconnect(id);
    },
  };
}
