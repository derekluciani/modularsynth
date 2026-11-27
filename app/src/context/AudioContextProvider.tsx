import React, { useEffect, useRef, useState, useCallback, useMemo } from "react";
import type { ReactNode } from "react";
import type {
  AudioContextType,
  AudioModuleRegistryItem,
  Connection,
  Patch,
  SerializedConnection,
} from "../audio/types";
import { createPatchConnections } from "../audio/patching";
import { DEFAULT_PATCH } from "../audio/defaultPatch";
import { createSequencerAudio } from "../audio/sequencerAudio";
import { SEQUENCER_ID } from "../audio/sequencerPattern";
import { AudioContextReact } from "./AudioContext";

interface AudioContextProviderProps {
  children: ReactNode;
}

export const AudioContextProvider: React.FC<AudioContextProviderProps> = ({ children }) => {
  const [audioGraph, setAudioGraph] = useState<{
    audioCtx: AudioContext;
    analyserNode: AnalyserNode;
    sequencerAudio: ReturnType<typeof createSequencerAudio>;
  } | null>(null);
  const audioCtx = audioGraph?.audioCtx ?? null;
  const analyserNode = audioGraph?.analyserNode ?? null;
  const sequencer = audioGraph?.sequencerAudio.transport ?? null;
  const [isWorkletLoaded, setIsWorkletLoaded] = useState(false);
  const [modules, setModules] = useState<Record<string, AudioModuleRegistryItem>>({});
  const modulesRef = useRef(modules);
  // Own live cables separately from the connection snapshot rendered by React.
  const [patchConnections] = useState(createPatchConnections);
  const [connections, setConnections] = useState<Connection[]>([]);
  const pendingPatchRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hasInitializedRef = useRef(false);

  useEffect(() => {
    const ctx = new (
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    )();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.connect(ctx.destination);
    const sequencerAudio = createSequencerAudio(ctx);

    // oxlint-disable-next-line react/set-state-in-effect -- Publish the external audio graph created on mount without waiting for the worklet.
    setAudioGraph({ audioCtx: ctx, analyserNode: analyser, sequencerAudio });

    let disposed = false;
    const loadWorklet = async () => {
      try {
        await ctx.audioWorklet.addModule("/processors/random-processor.js");
        if (!disposed) setIsWorkletLoaded(true);
      } catch (error) {
        if (!disposed) console.error("Failed to load AudioWorklet:", error);
      }
    };
    void loadWorklet();

    return () => {
      disposed = true;
      clearTimeout(pendingPatchRef.current);
      patchConnections.clear();
      sequencerAudio.dispose();
      void ctx.close().catch((error) => console.error("Failed to close AudioContext:", error));
    };
  }, [patchConnections]);

  const resumeContext = useCallback(async () => {
    if (audioCtx && audioCtx.state === "suspended") {
      await audioCtx.resume();
    }
  }, [audioCtx]);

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
      const sourceModule = modulesRef.current[sourceId];
      const destModule = modulesRef.current[destId];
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
      if (connectCable({ sourceId, sourceNode, destId, destInput })) {
        setConnections(patchConnections.getConnections());
      }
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

  const resetConnections = useCallback(() => {
    clearTimeout(pendingPatchRef.current);
    pendingPatchRef.current = undefined;
    patchConnections.clear();
    setConnections([]);
  }, [patchConnections]);

  const applyPatchGraph = useCallback(
    (patch: Patch) => {
      resetConnections();

      for (const [id, state] of Object.entries(patch.modules ?? {})) {
        if (id !== SEQUENCER_ID) modulesRef.current[id]?.setState?.(state);
      }

      // Preserve the delay for module parameters to update before restoring cables.
      pendingPatchRef.current = setTimeout(() => {
        pendingPatchRef.current = undefined;
        patch.connections?.forEach(connectCable);
        setConnections(patchConnections.getConnections());
      }, 50);
    },
    [connectCable, patchConnections, resetConnections],
  );

  const loadPatch = useCallback(
    (patch: Patch) => {
      hasInitializedRef.current = true;
      // Explicit loads always stop playback, even for legacy patches with no sequence.
      sequencer?.load(patch.modules?.[SEQUENCER_ID]);
      applyPatchGraph(patch);
    },
    [applyPatchGraph, sequencer],
  );

  const restoreDefaultPatch = useCallback(() => {
    loadPatch(DEFAULT_PATCH);
  }, [loadPatch]);

  // The sequencer starts with its own defaults. Set up only the rest of the graph
  // here so startup cannot undo edits or Play, or replace a user-loaded patch.
  useEffect(() => {
    if (hasInitializedRef.current) return;
    const timer = setTimeout(() => {
      if (hasInitializedRef.current) return;
      hasInitializedRef.current = true;
      applyPatchGraph(DEFAULT_PATCH);
    }, 100);
    return () => clearTimeout(timer);
  }, [modules, applyPatchGraph]);

  const value: AudioContextType = useMemo(
    () => ({
      audioCtx,
      analyserNode,
      sequencer,
      isWorkletLoaded,
      modules,
      connections,
      registerModule,
      unregisterModule,
      connect,
      disconnect,
      resetConnections,
      restoreDefaultPatch,
      resumeContext,
      loadPatch,
    }),
    [
      audioCtx,
      analyserNode,
      sequencer,
      isWorkletLoaded,
      modules,
      connections,
      registerModule,
      unregisterModule,
      connect,
      disconnect,
      resetConnections,
      restoreDefaultPatch,
      resumeContext,
      loadPatch,
    ],
  );

  return <AudioContextReact.Provider value={value}>{children}</AudioContextReact.Provider>;
};
