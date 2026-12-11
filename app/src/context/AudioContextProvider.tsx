import React, { useEffect, useRef, useState, useCallback, useMemo } from "react";
import type { ReactNode } from "react";
import type {
  AudioContextType,
  AudioModuleRegistryItem,
  Connection,
  Patch,
  RandomWorklet,
  SerializedConnection,
} from "../audio/types";
import { ADSR_ID } from "../audio/adsr";
import { createPatchConnections, hasSequencePitch } from "../audio/patching";
import { DEFAULT_PATCH } from "../audio/defaultPatch";
import { parsePatch } from "../audio/parsePatch";
import {
  getModule,
  preparePatchLoad,
  RANDOM_ID,
  RANDOM_OUTPUT,
  RANDOM_RATE,
} from "../audio/patchLoad";
import { RING_MOD_ID } from "../audio/ringMod";
import { REVERB_ID } from "../audio/reverb";
import { createSequencerAudio } from "../audio/sequencerAudio";
import { SEQUENCER_ID } from "../audio/sequencerPattern";
import { AudioContextReact } from "./AudioContext";

interface AudioContextProviderProps {
  children: ReactNode;
}

type PatchLoad =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "waiting"; patch: Patch }
  | { kind: "failed"; message: string };

function describePatchLoad(load: PatchLoad) {
  switch (load.kind) {
    case "idle":
      return null;
    case "reading":
      return "Reading patch file…";
    case "waiting":
      return `Waiting to load “${load.patch.name}” while audio modules initialize…`;
    case "failed":
      return load.message;
  }
}

function canResumeAudio(ctx: AudioContext) {
  // WebKit can report interrupted before the first explicit playback gesture.
  return ctx.state === "suspended" || ctx.state === "interrupted";
}

export const AudioContextProvider: React.FC<AudioContextProviderProps> = ({ children }) => {
  const [audioGraph, setAudioGraph] = useState<{
    audioCtx: AudioContext;
    analyserNode: AnalyserNode;
    speakerOutput: GainNode;
    sequencerAudio: ReturnType<typeof createSequencerAudio>;
  } | null>(null);
  const audioCtx = audioGraph?.audioCtx ?? null;
  const analyserNode = audioGraph?.analyserNode ?? null;
  const speakerOutput = audioGraph?.speakerOutput ?? null;
  const sequencer = audioGraph?.sequencerAudio.transport ?? null;
  const [randomWorklet, setRandomWorklet] = useState<RandomWorklet>({ kind: "loading" });
  const [modules, setModules] = useState<Record<string, AudioModuleRegistryItem>>({});
  const modulesRef = useRef(modules);
  // Modules initialize their own defaults, and the default patch has no cables.
  // Start empty without replaying a patch after the user can edit the live graph.
  const [patchConnections] = useState(createPatchConnections);
  const isOscillatorTuningLocked = useCallback(
    (id: string) => hasSequencePitch(patchConnections.getConnections(), id),
    [patchConnections],
  );
  const [connections, setConnections] = useState<Connection[]>([]);
  const [patchLoad, setPatchLoad] = useState<PatchLoad>({ kind: "idle" });
  const latestLoad = useRef<PatchLoad | null>(null);
  const cableRestoreTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const releaseStartupOutput = useCallback(() => {
    const load = latestLoad.current;
    // A superseding request inherits the guard, even if an earlier accepted
    // patch restores its cables while the new request is still pending.
    if (
      cableRestoreTimer.current !== undefined ||
      load?.kind === "reading" ||
      load?.kind === "waiting"
    )
      return;
    speakerOutput?.gain.setValueAtTime(1, speakerOutput.context.currentTime);
  }, [speakerOutput]);

  const publishPatchLoad = useCallback(
    (load: PatchLoad) => {
      latestLoad.current = load;
      setPatchLoad(load);
      if (load.kind === "idle" || load.kind === "failed") releaseStartupOutput();
    },
    [releaseStartupOutput],
  );

  useEffect(() => {
    let disposed = false;
    const ctx = new (
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    )();
    // Autoplay suspension alone lets starting a source during patch restore wake the context.
    // Explicitly suspend once before building the graph, even if it already reports suspended.
    // Don't wait for suspension to settle: WebKit can leave it pending before first playback.
    void ctx.suspend().catch((error) => {
      if (!disposed) console.error("Failed to suspend AudioContext at startup:", error);
    });
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    const speakerOutput = ctx.createGain();
    speakerOutput.connect(analyser).connect(ctx.destination);
    const sequencerAudio = createSequencerAudio(ctx);

    // oxlint-disable-next-line react/set-state-in-effect -- Publish the external audio graph created on mount without waiting for the worklet.
    setAudioGraph({ audioCtx: ctx, analyserNode: analyser, speakerOutput, sequencerAudio });

    let worklet: AudioWorkletNode | undefined;
    let output: GainNode | undefined;
    const workletEvents = new AbortController();
    const disposeWorklet = () => {
      workletEvents.abort();
      if (worklet) {
        worklet.port.onmessage = null;
        worklet.port.close();
        worklet.disconnect();
        worklet = undefined;
      }
      output?.disconnect();
      output = undefined;
    };
    const reportWorkletFailure = (error: unknown) => {
      if (disposed) return;
      disposeWorklet();
      console.error("Random audio worklet failed:", error);
      setRandomWorklet({ kind: "failed" });
    };
    const loadWorklet = async () => {
      try {
        await ctx.audioWorklet.addModule("/processors/random-processor.js");
        if (disposed) return;
        const node = new AudioWorkletNode(ctx, "random-processor");
        worklet = node;
        node.addEventListener("processorerror", reportWorkletFailure, {
          signal: workletEvents.signal,
        });
        const rate = node.parameters.get(RANDOM_RATE);
        if (!rate) throw new Error("Random worklet is missing its rate parameter");
        const gain = ctx.createGain();
        output = gain;
        gain.gain.value = 0;
        node.connect(gain);
        // The node constructor returns before the processor constructor finishes.
        node.port.onmessage = ({ data }: MessageEvent<unknown>) => {
          if (data !== "ready") return;
          node.port.onmessage = null;
          setRandomWorklet({ kind: "ready", output: gain, rate });
        };
      } catch (error) {
        reportWorkletFailure(error);
      }
    };
    void loadWorklet();

    return () => {
      disposed = true;
      latestLoad.current = null;
      clearTimeout(cableRestoreTimer.current);
      cableRestoreTimer.current = undefined;
      patchConnections.clear();
      disposeWorklet();
      sequencerAudio.dispose();
      void ctx.close().catch((error) => console.error("Failed to close AudioContext:", error));
    };
  }, [patchConnections]);

  const resumeContext = useCallback(async () => {
    if (audioCtx && canResumeAudio(audioCtx)) await audioCtx.resume();
  }, [audioCtx]);

  const selectPreset = useCallback(
    (patch: Patch) => {
      // Resume in the selection gesture, but don't expose cables from a dormant
      // patch. Leave an already audible patch playing while its replacement waits.
      if (audioCtx && canResumeAudio(audioCtx)) {
        speakerOutput?.gain.setValueAtTime(0, audioCtx.currentTime);
      }
      publishPatchLoad({ kind: "waiting", patch });
      void resumeContext().catch((error) => console.error("Failed to resume audio:", error));
    },
    [audioCtx, publishPatchLoad, resumeContext, speakerOutput],
  );

  const registerModule = useCallback((id: string, data: AudioModuleRegistryItem) => {
    modulesRef.current = { ...modulesRef.current, [id]: data };
    setModules(modulesRef.current);
  }, []);

  const unregisterModule = useCallback(
    (id: string) => {
      const next = { ...modulesRef.current };
      delete next[id];
      modulesRef.current = next;
      setModules(next);
      if (patchConnections.removeModule(id)) {
        setConnections(patchConnections.getConnections());
      }
    },
    [patchConnections],
  );

  useEffect(() => {
    if (!audioGraph) return;
    registerModule(SEQUENCER_ID, audioGraph.sequencerAudio.module);
    return () => unregisterModule(SEQUENCER_ID);
  }, [audioGraph, registerModule, unregisterModule]);

  const connectCable = useCallback(
    ({ sourceId, sourceNode, destId, destInput }: SerializedConnection) => {
      const sourceModule = getModule(modulesRef.current, sourceId);
      const destModule = getModule(modulesRef.current, destId);
      if (!sourceModule || !destModule) return false;

      return patchConnections.connect({
        sourceModule,
        sourceNodeName: sourceNode,
        destModule,
        destInputName: destInput,
      });
    },
    [patchConnections],
  );

  const connect = useCallback(
    (sourceId: string, sourceNode: string, destId: string, destInput: string) => {
      const added = connectCable({ sourceId, sourceNode, destId, destInput });
      if (added) setConnections(patchConnections.getConnections());
      return added;
    },
    [connectCable, patchConnections],
  );

  const disconnect = useCallback(
    (connectionId: string) => {
      if (patchConnections.disconnect(connectionId)) {
        setConnections(patchConnections.getConnections());
      }
    },
    [patchConnections],
  );

  const clearConnections = useCallback(() => {
    clearTimeout(cableRestoreTimer.current);
    cableRestoreTimer.current = undefined;
    patchConnections.clear();
    setConnections([]);
  }, [patchConnections]);

  const resetConnections = useCallback(() => {
    clearConnections();
    publishPatchLoad({ kind: "idle" });
  }, [clearConnections, publishPatchLoad]);

  const loadPatch = useCallback(
    (input: File) => {
      // A file selection supersedes earlier requests immediately, not when the read resolves.
      const reading: PatchLoad = { kind: "reading" };
      publishPatchLoad(reading);
      const readPatch = async () => {
        try {
          const content = await input.text();
          if (latestLoad.current !== reading) return;
          const patch = parsePatch(JSON.parse(content));
          if (!patch) throw new Error("Invalid patch format");
          publishPatchLoad({ kind: "waiting", patch });
        } catch (error) {
          if (latestLoad.current !== reading) return;
          console.error("Failed to import patch:", error);
          publishPatchLoad({
            kind: "failed",
            message: "Could not import the patch file. Check the file and try again.",
          });
        }
      };
      void readPatch();
    },
    [publishPatchLoad],
  );

  const applyReadyPatch = useCallback(() => {
    if (patchLoad.kind !== "waiting" || latestLoad.current !== patchLoad || !sequencer) return;
    const { patch } = patchLoad;
    // New modules also need defaults applied when a legacy patch omits them.
    const ringMod = getModule(modules, RING_MOD_ID);
    const adsr = getModule(modules, ADSR_ID);
    const reverb = getModule(modules, REVERB_ID);
    if (!ringMod || !adsr || !reverb) return;
    const prepared = preparePatchLoad(patch, modules);
    if (prepared.kind === "waiting") return;
    if (prepared.needsRandomAudio) {
      if (randomWorklet.kind === "failed") {
        publishPatchLoad({
          kind: "failed",
          message: `Could not load “${patch.name}”: Random audio is unavailable. Choose another patch or reload to retry.`,
        });
        return;
      }
      if (randomWorklet.kind !== "ready" || !getModule(modules, RANDOM_ID)?.outputs[RANDOM_OUTPUT])
        return;
    }

    // Replace the live graph only after the explicit request can be applied.
    sequencer.stop();
    clearConnections();
    for (const [id, state] of Object.entries(patch.modules)) {
      if (id !== SEQUENCER_ID) getModule(modules, id)?.setState(state);
    }
    if (!Object.hasOwn(patch.modules, RING_MOD_ID)) ringMod.setState({});
    if (!Object.hasOwn(patch.modules, ADSR_ID)) adsr.setState({});
    if (!Object.hasOwn(patch.modules, REVERB_ID)) reverb.setState({});

    // Let parameter effects run before connecting the patch's cables. Only another
    // accepted patch or a graph reset can cancel this restore, not a pending request.
    if (prepared.connections.length > 0) {
      cableRestoreTimer.current = setTimeout(() => {
        cableRestoreTimer.current = undefined;
        prepared.connections.forEach(connectCable);
        // Only restore patterns for tracks whose cables actually connected.
        sequencer.load(patch.modules[SEQUENCER_ID]);
        setConnections(patchConnections.getConnections());
        releaseStartupOutput();
      }, 50);
    } else {
      sequencer.load(patch.modules[SEQUENCER_ID]);
    }
    publishPatchLoad({ kind: "idle" });
  }, [
    clearConnections,
    connectCable,
    modules,
    patchConnections,
    patchLoad,
    publishPatchLoad,
    randomWorklet,
    releaseStartupOutput,
    sequencer,
  ]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- Apply to the external audio graph after its modules register, and publish the result.
    applyReadyPatch();
  }, [applyReadyPatch]);

  const restoreDefaultPatch = useCallback(() => {
    publishPatchLoad({ kind: "waiting", patch: DEFAULT_PATCH });
  }, [publishPatchLoad]);

  const value: AudioContextType = useMemo(
    () => ({
      audioCtx,
      analyserNode,
      speakerOutput,
      sequencer,
      randomWorklet,
      patchLoadMessage: describePatchLoad(patchLoad),
      modules,
      connections,
      isOscillatorTuningLocked,
      registerModule,
      unregisterModule,
      connect,
      disconnect,
      resetConnections,
      restoreDefaultPatch,
      resumeContext,
      selectPreset,
      loadPatch,
    }),
    [
      audioCtx,
      analyserNode,
      speakerOutput,
      sequencer,
      randomWorklet,
      patchLoad,
      modules,
      connections,
      isOscillatorTuningLocked,
      registerModule,
      unregisterModule,
      connect,
      disconnect,
      resetConnections,
      restoreDefaultPatch,
      resumeContext,
      selectPreset,
      loadPatch,
    ],
  );

  return <AudioContextReact.Provider value={value}>{children}</AudioContextReact.Provider>;
};
