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
import { createPatchConnections } from "../audio/patching";
import { getModule, hasSequencePitch, RANDOM_RATE } from "../audio/cableRules";
import { createPatchLoadLifecycle } from "../audio/patchLoadLifecycle";
import { createSequencerAudio } from "../audio/sequencerAudio";
import { SEQUENCER_ID } from "../audio/sequencerPattern";
import { AudioContextReact } from "./AudioContext";

interface AudioContextProviderProps {
  children: ReactNode;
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
    patchLoader: ReturnType<typeof createPatchLoadLifecycle>;
  } | null>(null);
  const audioCtx = audioGraph?.audioCtx ?? null;
  const analyserNode = audioGraph?.analyserNode ?? null;
  const speakerOutput = audioGraph?.speakerOutput ?? null;
  const sequencer = audioGraph?.sequencerAudio.transport ?? null;
  const patchLoader = audioGraph?.patchLoader;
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
  const [patchLoadMessage, setPatchLoadMessage] = useState<string | null>(null);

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
    const patchLoader = createPatchLoadLifecycle({
      sequencer: sequencerAudio.transport,
      clearConnections() {
        patchConnections.clear();
        setConnections([]);
      },
      connectCable,
      publishConnections: () => setConnections(patchConnections.getConnections()),
      publishMessage: setPatchLoadMessage,
    });

    // oxlint-disable-next-line react/set-state-in-effect -- Publish the external audio graph created on mount without waiting for the worklet.
    setAudioGraph({
      audioCtx: ctx,
      analyserNode: analyser,
      speakerOutput,
      sequencerAudio,
      patchLoader,
    });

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
      patchLoader.dispose();
      patchConnections.clear();
      disposeWorklet();
      sequencerAudio.dispose();
      void ctx.close().catch((error) => console.error("Failed to close AudioContext:", error));
    };
  }, [connectCable, patchConnections]);

  const resumeContext = useCallback(async () => {
    if (audioCtx && canResumeAudio(audioCtx)) await audioCtx.resume();
  }, [audioCtx]);

  const selectPreset = useCallback(
    (patch: Patch) => {
      // Resume in the selection gesture, but don't expose cables from a dormant
      // patch. Leave an already audible patch playing while its replacement waits.
      if (!patchLoader || !audioCtx || !speakerOutput) return;
      if (canResumeAudio(audioCtx)) {
        speakerOutput.gain.setValueAtTime(0, audioCtx.currentTime);
        void resumeContext().catch((error) => console.error("Failed to resume audio:", error));
        patchLoader.requestPatch({
          patch,
          releaseOutput: () => speakerOutput.gain.setValueAtTime(1, audioCtx.currentTime),
        });
      } else {
        patchLoader.requestPatch({ patch });
      }
    },
    [audioCtx, patchLoader, resumeContext, speakerOutput],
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

  useEffect(() => {
    patchLoader?.updateReadiness({ modules, randomWorklet: randomWorklet.kind });
  }, [modules, patchLoader, randomWorklet.kind]);

  const resetConnections = useCallback(() => patchLoader?.resetConnections(), [patchLoader]);
  const restoreDefaultPatch = useCallback(() => patchLoader?.restoreDefaultPatch(), [patchLoader]);
  const loadPatch = useCallback(
    (input: File) => {
      void patchLoader?.importPatch(() => input.text());
    },
    [patchLoader],
  );

  const value: AudioContextType = useMemo(
    () => ({
      audioCtx,
      analyserNode,
      speakerOutput,
      sequencer,
      randomWorklet,
      patchLoadMessage,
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
      patchLoadMessage,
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
