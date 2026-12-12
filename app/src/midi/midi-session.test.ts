/// <reference lib="es2024.promise" />

import { afterEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { createMidiSession, type MidiSession } from "./midi-session";
import { fakePort } from "./midi-test-fixtures";
import { createParameterControl, linearSlider } from "./parameter";

const preferenceKey = "modular-synth.midi.last-input";
const cc = (value: number) => Uint8Array.of(0xb0, 17, value);

function setup({ initial, saved }: { initial: ReturnType<typeof fakePort>[]; saved?: string }) {
  const ports = new Map(initial.map((port) => [port.id, port]));
  const access = Object.assign(new EventTarget(), { inputs: ports });
  const refresh = () => access.dispatchEvent(new Event("statechange"));
  const request = vi.fn(() => Promise.resolve(access));
  vi.stubGlobal("navigator", { requestMIDIAccess: request });

  const stored = new Map<string, string>();
  if (saved) stored.set(preferenceKey, saved);
  const write = vi.fn((key: string, value: string) => stored.set(key, value));
  const storage = vi.fn(() => ({
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: write,
  }));
  const session = createMidiSession(storage);
  onTestFinished(session.dispose);
  return { session, access, ports, refresh, request, storage, stored, write };
}

function registerLevel({ learn }: MidiSession, moduleId: string) {
  const changed = vi.fn<(value: number) => void>();
  const control = createParameterControl({
    options: {
      moduleId,
      moduleName: moduleId,
      parameterId: "level",
      label: "Level",
      scale: linearSlider({ min: 0, max: 1, step: 0.01 }),
    },
    initialValue: 0.5,
    setValue: changed,
  });
  onTestFinished(learn.register(control));
  return { assignment: { target: control.target.id, cc: 17, channel: 1 }, changed };
}

function whenSelected({ inputs }: MidiSession, id: string) {
  const { promise, resolve } = Promise.withResolvers<void>();
  const check = () => {
    const state = inputs.getSnapshot();
    if (
      state.kind === "ready" &&
      state.selection.kind === "selected" &&
      state.selection.input.id === id
    ) {
      unsubscribe();
      resolve();
    }
  };
  const unsubscribe = inputs.subscribe(check);
  onTestFinished(unsubscribe);
  check();
  return promise;
}

function activeProfile({ learn }: MidiSession) {
  const { profile } = learn.getSnapshot();
  if (!profile) throw new Error("Expected an active MIDI profile");
  return profile;
}

afterEach(() => vi.unstubAllGlobals());

describe("app MIDI session", () => {
  it("keeps the latest A→B→A handoff when B's open and A's close are delayed", async () => {
    const a = fakePort("a");
    const b = fakePort("b");
    const { session, request, storage, stored, write } = setup({ initial: [a, b] });
    const { inputs, learn } = session;
    const levelA = registerLevel(session, "osc-1");
    const levelB = registerLevel(session, "osc-2");
    stored.set("modular-synth.midi.v1:a", JSON.stringify([levelA.assignment]));
    stored.set("modular-synth.midi.v1:b", JSON.stringify([levelB.assignment]));
    // A CC as soon as the listener is installed must see the active profile.
    a.onListen.mockImplementation(() => a.send(cc(64)));
    b.onListen.mockImplementation(() => b.send(cc(64)));

    const aClosing = Promise.withResolvers<void>();
    const bOpening = Promise.withResolvers<void>();
    const bStarted = Promise.withResolvers<void>();
    a.close.mockImplementationOnce(async () => {
      await aClosing.promise;
      a.connection = "closed";
    });
    b.open.mockImplementationOnce(async () => {
      bStarted.resolve();
      await bOpening.promise;
      b.connection = "open";
    });
    onTestFinished(() => {
      aClosing.resolve();
      bOpening.resolve();
    });

    expect(request).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
    await inputs.enable();
    expect(request).toHaveBeenCalledExactlyOnceWith({ sysex: false });
    expect(inputs.getSnapshot()).toMatchObject({ selection: { kind: "none" } });
    expect(a.open).not.toHaveBeenCalled();
    await inputs.select("a");
    expect(levelA.changed).toHaveBeenCalledExactlyOnceWith(0.5);
    const stale = a.onmidimessage;
    expect(stale).toBeTypeOf("function");
    const firstProfile = activeProfile(session);

    const pendingB = inputs.select("b");
    await bStarted.promise;
    const latestA = inputs.select("a");
    expect(inputs.getSnapshot()).toMatchObject({
      selection: { kind: "opening", input: { id: "a" } },
    });
    expect(learn.getSnapshot().profile).toBeNull();
    expect(a.close).toHaveBeenCalledOnce();
    expect(a.open).toHaveBeenCalledOnce();
    expect(a.onmidimessage).toBeNull();
    expect(b.onmidimessage).toBeNull();
    stale?.({ data: cc(127) });
    expect(levelA.changed).toHaveBeenCalledOnce();

    aClosing.resolve();
    await latestA;
    expect(levelA.changed.mock.calls).toEqual([[0.5], [0.5]]);
    const latestProfile = activeProfile(session);
    expect(latestProfile.scope).not.toBe(firstProfile.scope);
    const latestSelection = inputs.getSnapshot();
    expect(latestSelection).toMatchObject({ selection: { kind: "selected", input: { id: "a" } } });

    bOpening.resolve();
    await pendingB;
    stale?.({ data: cc(127) }); // Same ID and port, but an earlier attachment.
    expect(b.onmidimessage).toBeNull();
    expect(inputs.getSnapshot()).toBe(latestSelection);
    expect(activeProfile(session)).toBe(latestProfile);
    expect(write.mock.calls).toEqual([
      [preferenceKey, "a"],
      [preferenceKey, "a"],
    ]);
    expect(levelB.changed).not.toHaveBeenCalled();
    expect(levelA.changed).toHaveBeenCalledTimes(2);
    a.send(cc(127));
    expect(levelA.changed).toHaveBeenLastCalledWith(1);
  });

  it("falls back to the exact saved input when a delayed manual switch fails", async () => {
    const a = fakePort("a", "Controller");
    const b = fakePort("b", "Controller");
    const other = fakePort("other", "Controller");
    const { session, ports, refresh, stored, write } = setup({ initial: [b, other], saved: "a" });
    const { inputs, learn } = session;
    const level = registerLevel(session, "osc-1");
    stored.set("modular-synth.midi.v1:a", JSON.stringify([level.assignment]));
    const opening = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    b.open.mockImplementationOnce(() => {
      started.resolve();
      return opening.promise;
    });
    onTestFinished(() => opening.resolve());

    await inputs.enable();
    expect(inputs.getSnapshot()).toMatchObject({ selection: { kind: "waiting" } });
    expect(b.open).not.toHaveBeenCalled();
    const failed = inputs.select("b");
    await started.promise;
    ports.set(a.id, a);
    refresh();
    expect(a.open).not.toHaveBeenCalled();
    expect(learn.getSnapshot().profile).toBeNull();
    expect(stored.get(preferenceKey)).toBe("a");

    opening.reject(new Error("Could not open B"));
    await failed;
    await whenSelected(session, "a");
    expect(a.open).toHaveBeenCalledOnce();
    expect(b.open).toHaveBeenCalledOnce();
    expect(b.onmidimessage).toBeNull();
    expect(other.open).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(learn.getSnapshot().assignments).toEqual([level.assignment]);
    a.send(cc(64));
    expect(level.changed).toHaveBeenCalledExactlyOnceWith(0.5);
  });

  it.each(["same port", "replacement"])(
    "restores the last-used profile and rearms pickup on reconnect (%s)",
    async (kind) => {
      const a = fakePort("a");
      const { session, ports, refresh, stored, request } = setup({ initial: [a], saved: "a" });
      const { inputs, learn } = session;
      const defaultLevel = registerLevel(session, "osc-1");
      const activeLevel = registerLevel(session, "osc-2");
      stored.set(
        "modular-synth.midi.v2:a",
        JSON.stringify({
          version: 2,
          defaultAssignments: [defaultLevel.assignment],
          customProfiles: [
            { id: "custom:live", name: "Live", assignments: [activeLevel.assignment] },
          ],
          activeId: "default",
        }),
      );
      await inputs.enable();
      await whenSelected(session, "a");
      learn.selectProfile(activeProfile(session).scope, "custom:live");
      const oldScope = activeProfile(session).scope;
      const stale = a.onmidimessage;
      expect(stale).toBeTypeOf("function");
      a.send(cc(64));
      a.send(cc(96));
      expect(activeLevel.changed.mock.calls).toEqual([[0.5], [0.76]]);
      activeLevel.changed.mockClear();

      const returning = kind === "replacement" ? fakePort("a") : a;
      if (returning === a) {
        a.state = "disconnected";
        refresh();
        expect(inputs.getSnapshot()).toMatchObject({ selection: { kind: "waiting" } });
        a.state = "connected";
        refresh();
      } else {
        ports.set(a.id, returning);
        // Reject the old port object even before its state changes or statechange arrives.
        stale?.({ data: cc(127) });
      }
      expect(learn.getSnapshot().profile).toBeNull();
      expect(a.onmidimessage).toBeNull();
      expect(learn.editProfile(oldScope, { kind: "delete" })).toEqual({ kind: "stale" });
      await whenSelected(session, "a");
      expect(activeProfile(session)).toMatchObject({ active: { id: "custom:live" } });
      expect(activeProfile(session).scope).not.toBe(oldScope);
      expect(learn.editProfile(oldScope, { kind: "rename", name: "Stale edit" })).toEqual({
        kind: "stale",
      });
      stale?.({ data: cc(0) }); // Must not seed pickup even after the same ID becomes current again.
      returning.send(cc(127));
      expect(activeLevel.changed).not.toHaveBeenCalled();
      returning.send(cc(64));
      returning.send(cc(32));
      expect(activeLevel.changed.mock.calls).toEqual([[0.5], [0.25]]);
      expect(defaultLevel.changed).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledOnce();
    },
  );

  it("stays lazy across effect cleanup and ignores a retired permission request", async () => {
    const a = fakePort("a");
    const { session, access, request, storage, stored, refresh } = setup({
      initial: [a],
      saved: "a",
    });
    const { inputs, learn } = session;
    const level = registerLevel(session, "osc-1");
    stored.set("modular-synth.midi.v1:a", JSON.stringify([level.assignment]));
    const removeListener = vi.spyOn(access, "removeEventListener");
    const retiredAccess = Object.assign(new EventTarget(), { inputs: new Map<string, typeof a>() });
    const retiredAddListener = vi.spyOn(retiredAccess, "addEventListener");
    const permission = Promise.withResolvers<typeof access>();
    request.mockReturnValueOnce(permission.promise);

    session.dispose(); // The provider's StrictMode cleanup runs before any user gesture.
    expect(inputs.getSnapshot()).toEqual({ kind: "inactive" });
    expect(request).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
    const oldEnable = inputs.enable();
    session.dispose();
    expect(inputs.getSnapshot()).toEqual({ kind: "inactive" });
    await inputs.enable();
    await whenSelected(session, "a");
    const selected = inputs.getSnapshot();
    permission.resolve(retiredAccess);
    await oldEnable;
    expect(retiredAddListener).not.toHaveBeenCalled();
    expect(inputs.getSnapshot()).toBe(selected);
    expect(request).toHaveBeenCalledTimes(2);

    const stale = a.onmidimessage;
    expect(stale).toBeTypeOf("function");
    session.dispose();
    refresh();
    stale?.({ data: cc(64) });
    expect(removeListener).toHaveBeenCalledExactlyOnceWith("statechange", expect.any(Function));
    expect(a.onmidimessage).toBeNull();
    expect(inputs.getSnapshot()).toEqual({ kind: "inactive" });
    expect(learn.getSnapshot().profile).toBeNull();
    expect(level.changed).not.toHaveBeenCalled();
  });

  it("does not publish a profile or save an input opened after app disposal", async () => {
    const a = fakePort("a");
    const { session, write } = setup({ initial: [a] });
    const { inputs, learn } = session;
    const opening = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    a.open.mockImplementationOnce(() => {
      started.resolve();
      return opening.promise;
    });
    a.close.mockImplementationOnce(() => {
      closed.resolve();
      return Promise.resolve();
    });
    onTestFinished(() => opening.resolve());

    await inputs.enable();
    const attempt = inputs.select("a");
    await started.promise;
    session.dispose();
    opening.resolve();
    await attempt;
    await closed.promise;
    expect(a.onmidimessage).toBeNull();
    expect(write).not.toHaveBeenCalled();
    expect(inputs.getSnapshot()).toEqual({ kind: "inactive" });
    expect(learn.getSnapshot().profile).toBeNull();
  });
});
