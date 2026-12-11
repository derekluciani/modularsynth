import { ADSR_ID } from "./adsr";
import { DEFAULT_PATCH } from "./defaultPatch";
import { allowsCable, cableEndpoints, enumCableError, getEnumPort } from "./patching";
import { SEQUENCER_ID } from "./sequencerPattern";
import { RING_MOD_ID } from "./ringMod";
import { REVERB_ID } from "./reverb";
import type { AudioModuleRegistryItem, Patch, SerializedConnection } from "./types";

export const RANDOM_ID = "random";
export const RANDOM_OUTPUT = "output";
export const RANDOM_RATE = "rate";
export const RANDOM_LEVEL = "level";

type Modules = Record<string, AudioModuleRegistryItem>;

export function getModule(modules: Modules, id: string) {
  return Object.hasOwn(modules, id) ? modules[id] : undefined;
}

function isKnownModule(modules: Modules, id: string) {
  // Older patches omit some fixed rack modules.
  return (
    id === SEQUENCER_ID ||
    id === RING_MOD_ID ||
    id === REVERB_ID ||
    id === ADSR_ID ||
    Object.hasOwn(DEFAULT_PATCH.modules, id) ||
    !!getModule(modules, id)
  );
}

function usesRandomAudio(cable: SerializedConnection, modules: Modules) {
  const { sourceId, sourceNode, destId, destInput } = cable;
  const sourceModule = getModule(modules, sourceId);
  const destModule = getModule(modules, destId);
  if (
    !sourceModule ||
    !destModule ||
    !allowsCable({ sourceModule, sourceNodeName: sourceNode, destModule, destInputName: destInput })
  )
    return false;

  const hasOutput =
    sourceId === RANDOM_ID
      ? sourceNode === RANDOM_OUTPUT
      : Object.hasOwn(sourceModule.outputs, sourceNode);
  const hasInput =
    destId === RANDOM_ID
      ? destInput === RANDOM_RATE || destInput === RANDOM_LEVEL
      : Object.hasOwn(destModule.inputs, destInput) || Object.hasOwn(destModule.params, destInput);
  return hasOutput && hasInput;
}

type PatchPreparation =
  | { kind: "waiting" }
  | { kind: "prepared"; connections: SerializedConnection[]; needsRandomAudio: boolean };

export function preparePatchLoad(patch: Patch, modules: Modules): PatchPreparation {
  const connections = patch.connections.filter(
    ({ sourceId, destId }) =>
      (sourceId !== SEQUENCER_ID || patch.modules[SEQUENCER_ID]?.version === 2) &&
      isKnownModule(modules, sourceId) &&
      isKnownModule(modules, destId),
  );
  const required = new Set(Object.keys(patch.modules).filter((id) => isKnownModule(modules, id)));
  for (const { sourceId, destId } of connections) {
    required.add(sourceId);
    required.add(destId);
  }
  if ([...required].some((id) => !getModule(modules, id))) return { kind: "waiting" };

  // Random registers its controls even before it has any live audio ports.
  let needsRandomAudio = false;
  const acceptedEnums: ReturnType<typeof cableEndpoints>[] = [];
  const usableConnections = connections.filter((cable) => {
    const { sourceId, sourceNode, destId, destInput } = cable;
    const sourceModule = getModule(modules, sourceId);
    const destModule = getModule(modules, destId);
    if (sourceModule && destModule && getEnumPort(destModule)?.name === destInput) {
      const ports = {
        sourceModule,
        sourceNodeName: sourceNode,
        destModule,
        destInputName: destInput,
      };
      if (enumCableError(ports, acceptedEnums)) return false;
      const randomSource = sourceId === RANDOM_ID;
      if (!randomSource && !Object.hasOwn(sourceModule.outputs, sourceNode)) return false;
      if (randomSource) needsRandomAudio = true;
      acceptedEnums.push(cableEndpoints(ports));
      return true;
    }
    if (sourceId !== RANDOM_ID && destId !== RANDOM_ID) return true;
    if (!usesRandomAudio(cable, modules)) return false;
    needsRandomAudio = true;
    return true;
  });
  return { kind: "prepared", connections: usableConnections, needsRandomAudio };
}
