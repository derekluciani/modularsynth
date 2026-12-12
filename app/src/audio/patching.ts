import { cableEndpoints, inspectCable, type CableAttachment, type CablePorts } from "./cableRules";
import type { Connection } from "./types";

const AMPLITUDE_SMOOTHING_SECONDS = 0.002;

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

function attachCable(attachment: CableAttachment): () => void {
  switch (attachment.kind) {
    case "control":
    case "signal":
      return attachment.attach();
    case "param": {
      const { source, param, smooth } = attachment;
      if (smooth) return connectSmoothedAmplitude(source, param);
      source.connect(param);
      return () => source.disconnect(param);
    }
    case "audio": {
      const { source, input } = attachment;
      source.connect(input);
      return () => source.disconnect(input);
    }
  }
}

export function createPatchConnections() {
  const cables = new Map<string, { connection: Connection; detach: () => void }>();

  const getConnections = () => Array.from(cables.values(), ({ connection }) => connection);

  const connect = (ports: CablePorts) => {
    const endpoints = cableEndpoints(ports);
    const { sourceModuleId, sourceNodeName, destModuleId, destInputName } = endpoints;
    const id = JSON.stringify([sourceModuleId, sourceNodeName, destModuleId, destInputName]);
    if (cables.has(id)) return false;
    const route = inspectCable(ports, getConnections());
    if (route.kind !== "ready") return false;

    const { attachment } = route;
    try {
      const detach = attachCable(attachment);
      cables.set(id, {
        connection: {
          id,
          ...endpoints,
          isParam: attachment.kind === "control" || attachment.kind === "param",
        },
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
    getConnections,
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
