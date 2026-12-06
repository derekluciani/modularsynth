import { describe, expect, it } from "vite-plus/test";
import { isInputId } from "./cc";
import { createInputPreference, createMappingStorage } from "./mapping-storage";

function inputId(value: string) {
  if (!isInputId(value)) throw new Error("Invalid MIDI input ID");
  return value;
}

const preferenceKey = "modular-synth.midi.last-input";
const input = inputId(preferenceKey);
const legacyKey = `modular-synth.midi.v1:${input}`;
const profilesKey = `modular-synth.midi.v2:${input}`;
const legacyRows = [{ target: "osc-1/level", channel: 1, cc: 17 }];

function memory() {
  const values = new Map([
    [legacyKey, JSON.stringify(legacyRows)],
    [preferenceKey, input],
  ]);
  const writes: string[] = [];
  const browser = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      writes.push(key);
      values.set(key, value);
    },
  };
  return { values, writes, browser };
}

describe("MIDI profile storage", () => {
  it("lazily migrates legacy mappings, keeps v1 and preferences untouched, and prioritizes edited v2 Default", () => {
    const { browser, values, writes } = memory();
    const store = createMappingStorage(() => browser);
    const { profiles } = store.read(input);
    expect(profiles).toEqual({
      defaultAssignments: legacyRows,
      customProfiles: [],
      activeId: "default",
    });
    expect(writes).toEqual([]);
    expect(store.write(input, { ...profiles, defaultAssignments: [] }).persisted).toBe(true);
    expect(writes).toEqual([profilesKey]);
    expect(values.get(legacyKey)).toBe(JSON.stringify(legacyRows));
    expect(createInputPreference(() => browser).read()).toEqual({ id: input, persisted: true });
    expect(createMappingStorage(() => browser).read(input).profiles.defaultAssignments).toEqual([]);
  });

  it.each([
    "{",
    JSON.stringify({ version: 3 }),
    JSON.stringify({
      version: 2,
      defaultAssignments: [],
      customProfiles: [],
      activeId: "custom:missing",
    }),
    JSON.stringify({
      version: 2,
      defaultAssignments: legacyRows,
      customProfiles: [{ id: "custom:copy", name: "dEfAuLt", assignments: [] }],
      activeId: "default",
    }),
    JSON.stringify({
      version: 2,
      defaultAssignments: [null],
      customProfiles: [],
      activeId: "default",
    }),
  ])("protects unreadable and unsupported profiles: %s", (value) => {
    const { browser, values, writes } = memory();
    values.set(profilesKey, value);
    const store = createMappingStorage(() => browser);
    const { profiles, persisted } = store.read(input);
    expect(persisted).toBe(false);
    expect(profiles.defaultAssignments).toEqual(legacyRows);
    const session = { ...profiles, defaultAssignments: [] };
    expect(store.write(input, session)).toEqual({ profiles: session, persisted: false });
    expect(store.read(input).profiles).toEqual(session);
    expect(values.get(profilesKey)).toBe(value);
    expect(writes).toEqual([]);
  });

  it.each([
    { key: profilesKey, payload: JSON.stringify({ version: 3, future: true }) },
    { key: profilesKey, payload: "{" },
    { key: legacyKey, payload: JSON.stringify({ invalid: true }) },
  ])(
    "rechecks $key before writing and preserves new unreadable data: $payload",
    ({ key, payload }) => {
      const { browser, values, writes } = memory();
      const store = createMappingStorage(() => browser);
      const { profiles } = store.read(input);
      expect(store.write(input, profiles).persisted).toBe(true);
      if (key === legacyKey) values.delete(profilesKey);
      values.set(key, payload);

      const session = { ...profiles, defaultAssignments: [] };
      expect(store.write(input, session)).toEqual({ profiles: session, persisted: false });
      expect(store.read(input)).toEqual({ profiles: session, persisted: false });
      expect(values.get(key)).toBe(payload);
      if (key === legacyKey) expect(values.has(profilesKey)).toBe(false);
      expect(writes).toEqual([profilesKey]);
    },
  );

  it.each([legacyKey, profilesKey])(
    "does not write if the initial read threw for %s",
    (deniedKey) => {
      const { browser, writes } = memory();
      let deny = true;
      const store = createMappingStorage(() => ({
        ...browser,
        getItem(key) {
          if (deny && key === deniedKey) throw new Error("Read denied");
          return browser.getItem(key);
        },
      }));
      const { profiles, persisted } = store.read(input);
      expect(persisted).toBe(false);
      deny = false;
      expect(store.write(input, profiles).persisted).toBe(false);
      expect(writes).toEqual([]);
    },
  );

  it("retains cached metadata and assignments when only writes are denied", () => {
    const { browser, writes } = memory();
    const store = createMappingStorage(() => ({
      ...browser,
      setItem() {
        throw new Error("Write denied");
      },
    }));
    const { profiles } = store.read(input);
    const copy = {
      id: "custom:copy",
      name: "Copy",
      assignments: profiles.defaultAssignments,
    } satisfies (typeof profiles.customProfiles)[number];
    const next = { ...profiles, customProfiles: [copy], activeId: copy.id };
    expect(store.write(input, next)).toEqual({ profiles: next, persisted: false });
    expect(store.read(input)).toEqual({ profiles: next, persisted: false });
    expect(writes).toEqual([]);
  });
});
