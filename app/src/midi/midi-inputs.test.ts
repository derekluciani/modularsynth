import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { MidiInputs } from "./midi-inputs";
import { createInputPreference } from "./mapping-storage";
import { fakePort } from "./midi-test-fixtures";

function deferred() {
  let resolve: (() => void) | undefined;
  const pending = new Promise<void>((done) => {
    resolve = done;
  });
  return { pending, finish: () => resolve?.() };
}

const statechange = new Event("statechange");
const message = { data: Uint8Array.of(0xb0, 17, 64) };
const preference = (id: string | null = null) =>
  createInputPreference(() => ({ getItem: () => id, setItem: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

describe("Web MIDI input lifecycle", () => {
  it("waits for a delayed close before reopening the same port on A→B→A", async () => {
    const first = fakePort("a");
    const second = fakePort("b");
    const closing = deferred();
    first.close.mockImplementationOnce(() =>
      closing.pending.then(() => {
        first.connection = "closed";
      }),
    );
    const access = Object.assign(new EventTarget(), {
      inputs: new Map([
        [first.id, first],
        [second.id, second],
      ]),
    });
    vi.stubGlobal("navigator", { requestMIDIAccess: () => Promise.resolve(access) });
    const receive = vi.fn();
    const inputs = new MidiInputs({ select: vi.fn(), receive }, preference());
    try {
      await inputs.enable();
      await inputs.select("a");
      await inputs.select("b");
      expect(first.close).toHaveBeenCalledOnce();
      expect(first.connection).toBe("open"); // Blink still reports open during close.
      const reopening = inputs.select("a");
      await Promise.resolve();
      expect(inputs.getSnapshot()).toMatchObject({
        selection: { kind: "opening", input: { id: "a" } },
      });
      expect(first.open).toHaveBeenCalledOnce();
      expect(first.onmidimessage).toBeNull();
      first.send(message.data);
      second.send(message.data);
      expect(receive).not.toHaveBeenCalled();

      closing.finish();
      await reopening;
      expect(first.open).toHaveBeenCalledTimes(2);
      expect(inputs.getSnapshot()).toMatchObject({
        selection: { kind: "selected", input: { id: "a" } },
      });
      second.send(message.data);
      first.send(message.data);
      expect(receive).toHaveBeenCalledExactlyOnceWith({ input: "a", data: message.data });
    } finally {
      closing.finish();
      inputs.dispose();
    }
  });

  it.each(["switch", "disconnect", "dispose"])(
    "ignores a pending open after %s",
    async (action) => {
      const first = fakePort("a");
      const second = fakePort("b");
      const opening = deferred();
      first.open.mockImplementationOnce(() => opening.pending);
      const access = Object.assign(new EventTarget(), {
        inputs: new Map([
          [first.id, first],
          [second.id, second],
        ]),
      });
      vi.stubGlobal("navigator", { requestMIDIAccess: () => Promise.resolve(access) });
      const select = vi.fn();
      const inputs = new MidiInputs({ select, receive: vi.fn() }, preference());
      try {
        await inputs.enable();
        const pending = inputs.select("a");
        await Promise.resolve();
        expect(first.open).toHaveBeenCalledOnce();
        if (action === "switch") await inputs.select("b");
        else if (action === "disconnect") {
          first.state = "disconnected";
          access.dispatchEvent(statechange);
          expect(inputs.getSnapshot()).toMatchObject({ selection: { kind: "disconnected" } });
        } else inputs.dispose();
        const snapshot = inputs.getSnapshot();
        expect(first.close).not.toHaveBeenCalled();
        opening.finish();
        await pending;
        expect(first.onmidimessage).toBeNull();
        expect(first.close).toHaveBeenCalledOnce();
        expect(select).not.toHaveBeenCalledWith("a");
        expect(inputs.getSnapshot()).toBe(snapshot);
      } finally {
        opening.finish();
        inputs.dispose();
      }
    },
  );

  it("serializes a same-object replug behind a stale restore and its delayed close", async () => {
    const port = fakePort("a");
    const opening = deferred();
    const closing = deferred();
    port.open.mockImplementationOnce(() => opening.pending);
    const access = Object.assign(new EventTarget(), { inputs: new Map([[port.id, port]]) });
    port.close.mockImplementationOnce(() =>
      closing.pending.then(() => {
        port.connection = "closed";
        access.dispatchEvent(statechange);
      }),
    );
    vi.stubGlobal("navigator", { requestMIDIAccess: () => Promise.resolve(access) });
    const select = vi.fn();
    const inputs = new MidiInputs({ select, receive: vi.fn() }, preference("a"));
    try {
      await inputs.enable();
      expect(port.open).toHaveBeenCalledOnce();
      port.state = "disconnected"; // The access map can retain the object while its state changes.
      access.dispatchEvent(statechange);
      expect(inputs.getSnapshot()).toMatchObject({ selection: { kind: "waiting" } });
      port.state = "connected";
      access.dispatchEvent(statechange);
      access.dispatchEvent(statechange);
      expect(inputs.getSnapshot()).toMatchObject({ selection: { kind: "opening" } });
      opening.finish();
      await vi.waitFor(() => expect(port.close).toHaveBeenCalledOnce());
      expect(port.open).toHaveBeenCalledOnce();
      expect(select).not.toHaveBeenCalledWith("a");
      expect(port.onmidimessage).toBeNull();
      closing.finish();
      await vi.waitFor(() => expect(port.onmidimessage).toBeTypeOf("function"));
      expect(port.open).toHaveBeenCalledTimes(2);
      expect(inputs.getSnapshot()).toMatchObject({ selection: { kind: "selected" } });
    } finally {
      opening.finish();
      closing.finish();
      inputs.dispose();
    }
  });

  it("lets the user retry after an open failure even if cleanup rejects", async () => {
    const port = fakePort("a");
    port.open.mockRejectedValueOnce(new Error("could not open"));
    port.close.mockRejectedValueOnce(new Error("could not close"));
    const access = Object.assign(new EventTarget(), { inputs: new Map([[port.id, port]]) });
    vi.stubGlobal("navigator", { requestMIDIAccess: () => Promise.resolve(access) });
    const inputs = new MidiInputs({ select: vi.fn(), receive: vi.fn() }, preference());
    try {
      await inputs.enable();
      await inputs.select("a");
      expect(inputs.getSnapshot()).toMatchObject({ selection: { kind: "failed" } });
      expect(port.onmidimessage).toBeNull();
      await inputs.select("a");
      expect(inputs.getSnapshot()).toMatchObject({ selection: { kind: "selected" } });
      expect(port.onmidimessage).toBeTypeOf("function");
    } finally {
      inputs.dispose();
    }
  });

  it("reports unsupported, blocked and empty access and permits an explicit retry", async () => {
    const inputs = new MidiInputs({ select: vi.fn(), receive: vi.fn() }, preference());
    vi.stubGlobal("navigator", {});
    await inputs.enable();
    expect(inputs.getSnapshot()).toEqual({ kind: "unavailable" });
    const requestMIDIAccess = vi
      .fn()
      .mockRejectedValueOnce(new Error("permission denied"))
      .mockResolvedValueOnce(Object.assign(new EventTarget(), { inputs: new Map() }));
    vi.stubGlobal("navigator", { requestMIDIAccess });
    await inputs.enable();
    expect(inputs.getSnapshot()).toEqual({ kind: "blocked" });
    await inputs.enable();
    expect(inputs.getSnapshot()).toEqual({
      kind: "ready",
      inputs: [],
      selection: { kind: "none" },
      preference: { id: null, persisted: true },
    });
    inputs.dispose();
  });

  it("ignores a permission request that resolves after teardown", async () => {
    const access = Object.assign(new EventTarget(), { inputs: new Map() });
    const addListener = vi.spyOn(access, "addEventListener");
    vi.stubGlobal("navigator", { requestMIDIAccess: () => Promise.resolve(access) });
    const inputs = new MidiInputs({ select: vi.fn(), receive: vi.fn() }, preference());
    const enabling = inputs.enable();
    inputs.dispose();
    await enabling;
    expect(addListener).not.toHaveBeenCalled();
    expect(inputs.getSnapshot()).toEqual({ kind: "inactive" });
  });
});
