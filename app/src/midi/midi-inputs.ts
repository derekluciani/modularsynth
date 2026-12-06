import { isInputId, type InputId } from "./cc";
import type { createInputPreference } from "./mapping-storage";
import { createSnapshotStore } from "./store";

type Input = { id: InputId; name: string };
type InputPreference = ReturnType<typeof createInputPreference>;
type Preference = ReturnType<InputPreference["read"]>;
type Selection =
  | { kind: "none" | "waiting" }
  | { kind: "opening" | "selected" | "disconnected" | "failed"; input: Input };
type Ready = {
  kind: "ready";
  inputs: readonly Input[];
  selection: Selection;
  preference: Preference;
};
type InputState = { kind: "inactive" | "requesting" | "unavailable" | "blocked" } | Ready;

type Access = Pick<MIDIAccess, "addEventListener" | "removeEventListener" | "inputs">;

type Connection = {
  port: MIDIInput;
  handler: (event: MIDIMessageEvent) => void;
  openStarted: boolean;
};

type InputCallbacks = {
  select: (id: InputId | null) => void;
  receive: (message: { input: InputId; data: unknown }) => void;
};

export class MidiInputs {
  private state = createSnapshotStore<InputState>({ kind: "inactive" });
  private access: Access | null = null;
  private request: symbol | null = null;
  private active: Connection | null = null;
  private portOperations = new WeakMap<MIDIInput, Promise<void>>();
  private preference: Preference = { id: null, persisted: true };
  private attemptedPreferredPort: MIDIInput | null = null;

  private callbacks: InputCallbacks;
  private preferenceStorage: InputPreference;

  constructor(callbacks: InputCallbacks, preferenceStorage: InputPreference) {
    this.callbacks = callbacks;
    this.preferenceStorage = preferenceStorage;
  }

  getSnapshot = this.state.getSnapshot;
  subscribe = this.state.subscribe;

  async enable() {
    if (this.access || this.request) return;
    if (globalThis.isSecureContext === false || typeof navigator.requestMIDIAccess !== "function") {
      this.state.publish({ kind: "unavailable" });
      return;
    }

    const request = Symbol();
    this.request = request;
    this.state.publish({ kind: "requesting" });
    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      if (this.request !== request) return;
      this.access = access;
      this.preference = this.preferenceStorage.read();
      access.addEventListener("statechange", this.refresh);
      this.refresh();
    } catch {
      if (this.request === request) {
        this.access?.removeEventListener("statechange", this.refresh);
        this.access = null;
        this.state.publish({ kind: "blocked" });
      }
    } finally {
      if (this.request === request) this.request = null;
    }
  }

  private queuePort(port: MIDIInput, run: () => Promise<void>) {
    // A delayed close can otherwise shut the port after it has already been reselected.
    const operation = (this.portOperations.get(port) ?? Promise.resolve()).then(run);
    this.portOperations.set(port, operation);
    const clear = () => {
      if (this.portOperations.get(port) === operation) this.portOperations.delete(port);
    };
    void operation.then(clear, clear);
    return operation;
  }

  private detach() {
    const connection = this.active;
    this.active = null;
    if (!connection) return;
    const { port, handler, openStarted } = connection;
    if (port.onmidimessage === handler) port.onmidimessage = null;
    if (openStarted) {
      void this.queuePort(port, async () => {
        try {
          await port.close();
        } catch {
          // The port may already have been unplugged. Release the queue either way.
        }
      });
    }
  }

  private isCurrent(connection: Connection) {
    if (this.active !== connection) return false;
    const { port } = connection;
    if (port.state === "connected" && this.access?.inputs.get(port.id) === port) return true;
    this.refresh();
    return false;
  }

  private refresh = () => {
    if (!this.access) return;
    const connected: Input[] = [];
    const previous = this.getSnapshot();
    const current = this.active?.port;
    let stillConnected = false;
    this.access.inputs.forEach((port) => {
      if (port.state !== "connected" || !isInputId(port.id)) return;
      connected.push({ id: port.id, name: port.name?.trim() || "Unnamed MIDI input" });
      if (port === current) stillConnected = true;
    });

    // Distinguish identical devices in the selector without exposing browser-generated IDs.
    const inputs = connected.map((input) => {
      const matches = connected.filter(({ name }) => name === input.name);
      return matches.length < 2
        ? input
        : { ...input, name: `${input.name} (${matches.indexOf(input) + 1})` };
    });
    const preferred = inputs.find(({ id }) => id === this.preference.id);
    const preferredPort = preferred && this.access.inputs.get(preferred.id);
    // Ignore open/close events on this attachment, but allow a retry after a physical disconnect.
    if (this.attemptedPreferredPort !== preferredPort) this.attemptedPreferredPort = null;

    let selection: Selection = previous.kind === "ready" ? previous.selection : { kind: "none" };
    if (
      current &&
      !stillConnected &&
      (selection.kind === "selected" || selection.kind === "opening")
    ) {
      this.detach();
      this.callbacks.select(null);
      selection =
        selection.input.id === this.preference.id
          ? { kind: "waiting" }
          : { kind: "disconnected", input: selection.input };
    } else if (
      this.preference.id &&
      !preferred &&
      (selection.kind === "none" ||
        (selection.kind === "failed" && selection.input.id === this.preference.id))
    ) {
      selection = { kind: "waiting" };
    }
    const next: Ready = {
      kind: "ready",
      inputs,
      selection,
      preference: this.preference,
    };
    if (
      previous.kind !== "ready" ||
      selection !== previous.selection ||
      inputs.length !== previous.inputs.length ||
      inputs.some(
        (input, index) =>
          input.id !== previous.inputs[index].id || input.name !== previous.inputs[index].name,
      )
    )
      this.state.publish(next);

    if (
      !this.active &&
      preferred &&
      preferredPort &&
      preferredPort !== this.attemptedPreferredPort
    ) {
      void this.open({ input: preferred, port: preferredPort, state: next, source: "restore" });
    }
  };

  select = (id: string) => {
    const state = this.getSnapshot();
    if (state.kind !== "ready" || !this.access) return;
    const input = state.inputs.find((candidate) => candidate.id === id);
    const port = input && this.access.inputs.get(input.id);
    if (!input || !port || port.state !== "connected" || this.active?.port === port) return;
    return this.open({ input, port, state, source: "manual" });
  };

  private open({
    input,
    port,
    state,
    source,
  }: {
    input: Input;
    port: MIDIInput;
    state: Ready;
    source: "manual" | "restore";
  }) {
    this.detach();
    const connection: Connection = {
      port,
      openStarted: false,
      handler: (event) => {
        if (this.isCurrent(connection))
          this.callbacks.receive({ input: input.id, data: event.data });
      },
    };
    this.active = connection;
    this.callbacks.select(null);
    this.state.publish({ ...state, selection: { kind: "opening", input } });
    return this.queuePort(port, async () => {
      if (!this.isCurrent(connection)) return;
      // A queued restore superseded by a manual choice must not use this attachment’s attempt.
      if (input.id === this.preference.id) this.attemptedPreferredPort = port;
      connection.openStarted = true;
      try {
        await port.open();
      } catch {
        if (!this.isCurrent(connection)) return;
        this.detach();
        const latest = this.getSnapshot();
        if (latest.kind === "ready") {
          this.state.publish({ ...latest, selection: { kind: "failed", input } });
          this.refresh();
        }
        return;
      }
      if (!this.isCurrent(connection)) return;
      const latest = this.getSnapshot();
      if (latest.kind !== "ready") return;
      if (source === "manual") {
        this.preference = { id: input.id, persisted: this.preferenceStorage.write(input.id) };
        this.attemptedPreferredPort = port;
      }
      this.callbacks.select(input.id);
      port.onmidimessage = connection.handler;
      this.state.publish({
        ...latest,
        selection: { kind: "selected", input },
        preference: this.preference,
      });
    });
  }

  dispose = () => {
    this.request = null;
    this.access?.removeEventListener("statechange", this.refresh);
    this.access = null;
    this.detach();
    this.attemptedPreferredPort = null;
    this.callbacks.select(null);
    if (this.getSnapshot().kind !== "inactive") this.state.publish({ kind: "inactive" });
  };
}
