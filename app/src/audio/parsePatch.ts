import type { Patch, SerializedConnection } from "./types";

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

function parseCable(input: unknown): SerializedConnection | null {
  if (!isRecord(input)) return null;
  const { sourceId, sourceNode, destId, destInput } = input;
  return typeof sourceId === "string" &&
    typeof sourceNode === "string" &&
    typeof destId === "string" &&
    typeof destInput === "string"
    ? { sourceId, sourceNode, destId, destInput }
    : null;
}

export function parsePatch(input: unknown): Patch | null {
  if (!isRecord(input) || !isRecord(input.modules) || !Array.isArray(input.connections))
    return null;
  const entries: [string, Record<string, unknown>][] = [];
  for (const [id, state] of Object.entries(input.modules)) {
    if (isRecord(state)) entries.push([id, state]);
  }
  return {
    name: typeof input.name === "string" ? input.name : "Imported Patch",
    patchID:
      typeof input.patchID === "number" && Number.isFinite(input.patchID) ? input.patchID : 0,
    modules: Object.fromEntries(entries),
    // Port compatibility is checked by the live connection registry for all cables.
    connections: input.connections.map(parseCable).filter((cable) => cable !== null),
  };
}

export function parseSavedPatches(input: unknown): Patch[] {
  return Array.isArray(input) ? input.map(parsePatch).filter((patch) => patch !== null) : [];
}
