import {
  isControlNumber,
  isInputId,
  isMidiChannel,
  sameSource,
  type CcSource,
  type InputId,
} from "./cc";
import { isTargetId, type TargetId } from "./parameter";

export type Assignment = CcSource & { target: TargetId };
export const DEFAULT_PROFILE_ID = "default";
const DEFAULT_PROFILE_NAME = "Default";

type CustomProfileId = `custom:${string}`;
export type CustomProfile = {
  id: CustomProfileId;
  name: string;
  assignments: readonly Assignment[];
};
export type DeviceProfiles = {
  defaultAssignments: readonly Assignment[];
  customProfiles: readonly CustomProfile[];
  activeId: typeof DEFAULT_PROFILE_ID | CustomProfileId;
};

type StoredProfiles = { profiles: DeviceProfiles; persisted: boolean };
type CachedProfiles = StoredProfiles & { canWrite: boolean };

const defaults = (assignments: readonly Assignment[] = []): DeviceProfiles => ({
  defaultAssignments: assignments,
  customProfiles: [],
  activeId: DEFAULT_PROFILE_ID,
});

type DefaultProfile = Omit<CustomProfile, "id"> & { id: typeof DEFAULT_PROFILE_ID };
export const availableProfiles = ({
  defaultAssignments,
  customProfiles,
}: DeviceProfiles): [DefaultProfile, ...CustomProfile[]] => [
  { id: DEFAULT_PROFILE_ID, name: DEFAULT_PROFILE_NAME, assignments: defaultAssignments },
  ...customProfiles,
];

export function validateProfileName(
  profiles: DeviceProfiles,
  name: string,
  except?: CustomProfileId,
) {
  if (!name) return "Enter a profile name.";
  if (
    availableProfiles(profiles).some(
      ({ id, name: existing }) => id !== except && existing.toLowerCase() === name.toLowerCase(),
    )
  )
    return "A profile with that name already exists. Enter a different name.";
  return null;
}

export const conflictsWith = (existing: Assignment, next: Assignment) =>
  existing.target === next.target || sameSource(existing, next);

function parseAssignments(stored: readonly unknown[]): Assignment[] {
  const parsed: Assignment[] = [];
  for (const input of stored) {
    if (
      typeof input !== "object" ||
      input === null ||
      !("target" in input) ||
      !("channel" in input) ||
      !("cc" in input)
    )
      continue;
    const { target, channel, cc } = input;
    if (!isTargetId(target) || !isMidiChannel(channel) || !isControlNumber(cc)) continue;
    const assignment = { target, channel, cc };
    if (!parsed.some((existing) => conflictsWith(existing, assignment))) parsed.push(assignment);
  }
  return parsed;
}

function parseLegacy(json: string | null) {
  const value: unknown = json === null ? [] : JSON.parse(json);
  if (!Array.isArray(value)) throw new Error("Invalid legacy MIDI mappings");
  return defaults(parseAssignments(value));
}

function isCustomProfileId(value: unknown): value is CustomProfileId {
  return typeof value === "string" && value.startsWith("custom:") && value.length > 7;
}

function readAssignments(value: unknown) {
  if (!Array.isArray(value)) throw new Error("Invalid MIDI profile assignments");
  const assignments = parseAssignments(value);
  if (assignments.length !== value.length) throw new Error("Invalid MIDI profile assignment");
  return assignments;
}

function parseProfiles(json: string): DeviceProfiles {
  const value: unknown = JSON.parse(json);
  if (
    typeof value !== "object" ||
    value === null ||
    !("version" in value) ||
    value.version !== 2 ||
    !("defaultAssignments" in value) ||
    !("customProfiles" in value) ||
    !Array.isArray(value.customProfiles) ||
    !("activeId" in value)
  )
    throw new Error("Invalid or unsupported MIDI profiles");

  const profiles = defaults(readAssignments(value.defaultAssignments));
  const customProfiles: CustomProfile[] = [];
  for (const row of value.customProfiles) {
    const item: unknown = row;
    if (
      typeof item !== "object" ||
      item === null ||
      !("id" in item) ||
      !isCustomProfileId(item.id) ||
      !("name" in item) ||
      typeof item.name !== "string" ||
      item.name !== item.name.trim() ||
      !("assignments" in item) ||
      customProfiles.some(({ id }) => id === item.id) ||
      validateProfileName({ ...profiles, customProfiles }, item.name)
    )
      throw new Error("Invalid MIDI profile");
    customProfiles.push({
      id: item.id,
      name: item.name,
      assignments: readAssignments(item.assignments),
    });
  }

  const activeId =
    value.activeId === DEFAULT_PROFILE_ID
      ? DEFAULT_PROFILE_ID
      : customProfiles.find(({ id }) => id === value.activeId)?.id;
  if (!activeId) throw new Error("Unknown active MIDI profile");
  return { ...profiles, customProfiles, activeId };
}

type GetStorage = () => Pick<Storage, "getItem" | "setItem">;

// Keep the preference outside the per-input key namespace: an input ID could be any string.
export function createInputPreference(getStorage: GetStorage) {
  const key = "modular-synth.midi.last-input";
  return {
    read(): { id: InputId | null; persisted: boolean } {
      try {
        const id = getStorage().getItem(key);
        return { id: isInputId(id) ? id : null, persisted: true };
      } catch {
        return { id: null, persisted: false };
      }
    },
    write(id: InputId): boolean {
      try {
        getStorage().setItem(key, id);
        return true;
      } catch {
        return false;
      }
    },
  };
}

// Separate namespaces even when a Web MIDI ID contains punctuation or a storage key.
const profileKey = (id: InputId) => `modular-synth.midi.v2:${id}`;
const legacyKey = (id: InputId) => `modular-synth.midi.v1:${id}`;

export function createMappingStorage(getStorage: GetStorage) {
  const cache = new Map<InputId, CachedProfiles>();

  function load(id: InputId): CachedProfiles {
    const cached = cache.get(id);
    if (cached) return cached;
    const data = readStored(id);
    cache.set(id, data);
    return data;
  }

  function readStored(id: InputId): CachedProfiles {
    let canWrite = true;
    try {
      const json = getStorage().getItem(profileKey(id));
      if (json !== null) return { profiles: parseProfiles(json), persisted: true, canWrite };
    } catch {
      // A legacy fallback may still be readable, but never overwrite an unreadable v2 record.
      canWrite = false;
    }
    try {
      // Migrate lazily: keep v1 untouched and write v2 only after the user's first edit.
      const profiles = parseLegacy(getStorage().getItem(legacyKey(id)));
      return { profiles, persisted: canWrite, canWrite };
    } catch {
      return { profiles: defaults(), persisted: false, canWrite: false };
    }
  }

  return {
    read(id: InputId): StoredProfiles {
      const { profiles, persisted } = load(id);
      return { profiles, persisted };
    },
    write(id: InputId, profiles: DeviceProfiles): StoredProfiles {
      // Keep the session cache, but never overwrite data we couldn't read at load or at save.
      // This is a format check, not cross-tab synchronization or conflict resolution.
      const canWrite = load(id).canWrite && readStored(id).canWrite;
      let persisted = false;
      if (canWrite) {
        try {
          getStorage().setItem(profileKey(id), JSON.stringify({ version: 2, ...profiles }));
          persisted = true;
        } catch {
          // Keep working in this session, including across input changes.
        }
      }
      cache.set(id, { profiles, persisted, canWrite });
      return { profiles, persisted };
    },
  };
}
