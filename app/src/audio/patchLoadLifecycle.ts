import { ADSR_ID } from "./adsr";
import { DEFAULT_PATCH } from "./defaultPatch";
import { parsePatch } from "./parsePatch";
import { getModule, preparePatchLoad, RANDOM_ID, RANDOM_OUTPUT } from "./patchLoad";
import { REVERB_ID } from "./reverb";
import { RING_MOD_ID } from "./ringMod";
import { SEQUENCER_ID } from "./sequencerPattern";
import type { createSequencerTransport } from "./sequencerTransport";
import type { AudioModuleRegistryItem, Patch, RandomWorklet, SerializedConnection } from "./types";

type PendingRequest = { kind: "reading" } | { kind: "waiting"; patch: Patch };
type Readiness = {
  modules: Record<string, AudioModuleRegistryItem>;
  randomWorklet: RandomWorklet["kind"];
};
type PatchLoadPorts = {
  sequencer: Pick<ReturnType<typeof createSequencerTransport>, "stop" | "load">;
  clearConnections: () => void;
  connectCable: (cable: SerializedConnection) => boolean;
  publishConnections: () => void;
  publishMessage: (message: string | null) => void;
};

const CABLE_RESTORE_DELAY_MS = 50;

export function createPatchLoadLifecycle(ports: PatchLoadPorts) {
  let readiness: Readiness | undefined;
  // A request reading or waiting for ports does not cancel an accepted restore.
  let pendingRequest: PendingRequest | undefined;
  let acceptedRestore: ReturnType<typeof setTimeout> | undefined;
  let releaseStartupGuard: (() => void) | undefined;

  function releaseWhenSettled() {
    if (pendingRequest || acceptedRestore !== undefined) return;
    const release = releaseStartupGuard;
    releaseStartupGuard = undefined;
    release?.();
  }

  function finishRequest(message: string | null) {
    pendingRequest = undefined;
    ports.publishMessage(message);
    releaseWhenSettled();
  }

  function invalidate() {
    pendingRequest = undefined;
    cancelRestore();
  }

  function cancelRestore() {
    clearTimeout(acceptedRestore);
    acceptedRestore = undefined;
  }

  function installIfReady() {
    if (pendingRequest?.kind !== "waiting" || !readiness) return;
    const { patch } = pendingRequest;
    const { modules, randomWorklet } = readiness;
    // Apply defaults for fixed rack modules that older patches omit.
    const ringMod = getModule(modules, RING_MOD_ID);
    const adsr = getModule(modules, ADSR_ID);
    const reverb = getModule(modules, REVERB_ID);
    if (!ringMod || !adsr || !reverb) return;
    const prepared = preparePatchLoad(patch, modules);
    if (prepared.kind === "waiting") return;
    if (prepared.needsRandomAudio) {
      if (randomWorklet === "failed") {
        finishRequest(
          `Could not load “${patch.name}”: Random audio is unavailable. Choose another patch or reload to retry.`,
        );
        return;
      }
      // Worklet readiness can arrive before Random registers its live ports.
      if (randomWorklet !== "ready" || !getModule(modules, RANDOM_ID)?.outputs[RANDOM_OUTPUT])
        return;
    }

    cancelRestore();
    ports.sequencer.stop();
    ports.clearConnections();
    for (const [id, state] of Object.entries(patch.modules)) {
      if (id !== SEQUENCER_ID) getModule(modules, id)?.setState(state);
    }
    if (!Object.hasOwn(patch.modules, RING_MOD_ID)) ringMod.setState({});
    if (!Object.hasOwn(patch.modules, ADSR_ID)) adsr.setState({});
    if (!Object.hasOwn(patch.modules, REVERB_ID)) reverb.setState({});

    const patterns = patch.modules[SEQUENCER_ID];
    const { connections } = prepared;
    if (connections.length > 0) {
      // Let the settings effects run before restoring cables. The Sequencer only
      // loads patterns for tracks created by successful cable attachments.
      acceptedRestore = setTimeout(() => {
        connections.forEach(ports.connectCable);
        ports.sequencer.load(patterns);
        ports.publishConnections();
        acceptedRestore = undefined;
        releaseWhenSettled();
      }, CABLE_RESTORE_DELAY_MS);
    } else {
      ports.sequencer.load(patterns);
    }
    finishRequest(null);
  }

  function requestPatch({ patch, releaseOutput }: { patch: Patch; releaseOutput?: () => void }) {
    // The browser may have guarded a gesture-time resume. Carry that guard
    // across supersession until both the request and cable restore settle.
    if (releaseOutput) releaseStartupGuard = releaseOutput;
    pendingRequest = { kind: "waiting", patch };
    ports.publishMessage(`Waiting to load “${patch.name}” while audio modules initialize…`);
    installIfReady();
  }

  return {
    requestPatch,
    async importPatch(readFile: () => Promise<string>) {
      const reading: PendingRequest = { kind: "reading" };
      pendingRequest = reading;
      ports.publishMessage("Reading patch file…");
      let patch: Patch;
      try {
        const content = await readFile();
        if (pendingRequest !== reading) return;
        const parsed = parsePatch(JSON.parse(content));
        if (!parsed) throw new Error("Invalid patch format");
        patch = parsed;
      } catch (error) {
        if (pendingRequest !== reading) return;
        console.error("Failed to import patch:", error);
        finishRequest("Could not import the patch file. Check the file and try again.");
        return;
      }
      requestPatch({ patch });
    },
    updateReadiness(next: Readiness) {
      readiness = next;
      installIfReady();
    },
    resetConnections() {
      invalidate();
      ports.clearConnections();
      finishRequest(null);
    },
    restoreDefaultPatch() {
      invalidate();
      requestPatch({ patch: DEFAULT_PATCH });
    },
    dispose() {
      invalidate();
      releaseStartupGuard = undefined;
    },
  };
}
