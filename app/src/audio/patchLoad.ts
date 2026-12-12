import { ADSR_ID } from "./adsr";
import { cableEndpoints, getModule, inspectCable } from "./cableRules";
import { DEFAULT_PATCH } from "./defaultPatch";
import { SEQUENCER_ID } from "./sequencerPattern";
import { RING_MOD_ID } from "./ringMod";
import { REVERB_ID } from "./reverb";
import type { AudioModuleRegistryItem, Patch, SerializedConnection } from "./types";

type Modules = Record<string, AudioModuleRegistryItem>;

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

type PatchPreparation =
  | { kind: "waiting" }
  | {
      kind: "prepared";
      connections: SerializedConnection[];
      randomAudio: "unused" | "dormant" | "ready";
    };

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

  // Restore builds a fresh graph. Validate in wire order against routes already accepted here,
  // including valid dormant cables that will attach once Random has registered its audio ports.
  let randomAudio: "unused" | "dormant" | "ready" = "unused";
  const accepted: ReturnType<typeof cableEndpoints>[] = [];
  const usableConnections = connections.filter((cable) => {
    const { sourceId, sourceNode, destId, destInput } = cable;
    const sourceModule = getModule(modules, sourceId);
    const destModule = getModule(modules, destId);
    if (!sourceModule || !destModule) return false;
    const ports = {
      sourceModule,
      sourceNodeName: sourceNode,
      destModule,
      destInputName: destInput,
    };
    const route = inspectCable(ports, accepted);
    if (route.kind === "rejected") return false;
    if (route.kind === "dormant") randomAudio = "dormant";
    else if (randomAudio === "unused" && route.usesRandomAudio) randomAudio = "ready";
    accepted.push(cableEndpoints(ports));
    return true;
  });
  return { kind: "prepared", connections: usableConnections, randomAudio };
}
