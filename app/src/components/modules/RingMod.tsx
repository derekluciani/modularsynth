import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createRingMod, RING_MOD_DEFAULTS, RING_MOD_ID, RING_MOD_NAME } from "../../audio/ringMod";
import type { AudioModuleRegistryItem } from "../../audio/types";
import { useAudioModule } from "../../audio/useAudioModule";
import { useAudioContext } from "../../context/AudioContext";
import { linearSlider, logarithmicSlider } from "../../midi/parameter";
import { useContinuousParameter } from "../../midi/useContinuousParameter";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Slider } from "../ui/slider";

const frequencyRange = { min: 0.1, max: 2000 };
const frequencyScale = logarithmicSlider(frequencyRange);
const mixScale = linearSlider({ min: 0, max: 1, step: 0.01 });

function boundedSetting(input: unknown, { min, max }: { min: number; max: number }) {
  if (typeof input === "number" && Number.isFinite(input)) {
    return Math.max(min, Math.min(max, input));
  }
}

export function RingMod() {
  const { audioCtx, connections } = useAudioContext();
  const lockDescriptionId = useId();
  const locked = connections.some(
    ({ destModuleId, destInputName }) => destModuleId === RING_MOD_ID && destInputName === "mod",
  );
  const graphRef = useRef<ReturnType<typeof createRingMod> | null>(null);
  const [graph, setGraph] = useState<ReturnType<typeof createRingMod> | null>(null);
  const {
    value: hz,
    setFromPatch: setFrequency,
    slider: frequencySlider,
  } = useContinuousParameter(
    {
      moduleId: RING_MOD_ID,
      moduleName: RING_MOD_NAME,
      parameterId: "frequency",
      label: "Frequency",
      scale: frequencyScale,
      // MIDI must check the live graph, even before React publishes the new cable list.
      isLocked: () => graphRef.current?.hasExternalModulator() ?? false,
    },
    RING_MOD_DEFAULTS.frequency,
  );
  const {
    value: wet,
    setFromPatch: setMix,
    slider: mixSlider,
  } = useContinuousParameter(
    {
      moduleId: RING_MOD_ID,
      moduleName: RING_MOD_NAME,
      parameterId: "mix",
      label: "Mix",
      scale: mixScale,
    },
    RING_MOD_DEFAULTS.mix,
  );
  const frequencyRef = useRef(hz);
  const mixRef = useRef(wet);

  useEffect(() => {
    if (!audioCtx) return;
    const nodes = createRingMod({
      context: audioCtx,
      frequency: frequencyRef.current,
      mix: mixRef.current,
    });
    graphRef.current = nodes;
    // oxlint-disable-next-line react/set-state-in-effect -- Register the Web Audio nodes after creating them.
    setGraph(nodes);
    return () => {
      graphRef.current = null;
      nodes.dispose();
    };
  }, [audioCtx]);

  useEffect(() => {
    frequencyRef.current = hz;
    graph?.setFrequency(hz);
  }, [graph, hz]);
  useEffect(() => {
    mixRef.current = wet;
    graph?.setMix(wet);
  }, [graph, wet]);

  const definition = useMemo((): Omit<AudioModuleRegistryItem, "id"> | null => {
    if (!graph) return null;
    return {
      type: "RingMod",
      inputs: { input: graph.input, mod: graph.modInput },
      outputs: { output: graph.output },
      params: {},
      ringMod: graph,
      getState: () => ({ frequency: frequencyRef.current, mix: mixRef.current }),
      setState(state) {
        const hz = boundedSetting(state.frequency, frequencyRange);
        const wet = boundedSetting(state.mix, mixScale);
        if (hz !== undefined) setFrequency(hz);
        if (wet !== undefined) setMix(wet);
      },
    };
  }, [graph, setFrequency, setMix]);
  useAudioModule(RING_MOD_ID, definition);

  const frequencyText = `${Number(hz.toPrecision(hz < 10 ? 2 : 4))} Hz`;
  const mixText = `${Math.round(wet * 100)}%`;
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-zinc-100">{RING_MOD_NAME}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
            <span className="leading-none select-none">Frequency</span>
            <span>{frequencyText}</span>
          </div>
          <Slider
            {...frequencySlider}
            disabled={locked}
            thumbValueText={frequencyText}
            thumbDescribedBy={locked ? lockDescriptionId : undefined}
            className="[&_[data-slot=slider-range]]:bg-indigo-400 data-[disabled]:[&_[data-slot=slider-range]]:hidden data-[disabled]:[&_[data-slot=slider-thumb]]:opacity-0"
          />
          <p id={lockDescriptionId} className="text-xs text-zinc-400">
            {locked ? "Mod In controls the effect" : "Internal sine"}
          </p>
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
            <span className="leading-none select-none">Mix</span>
            <span>{mixText}</span>
          </div>
          <Slider
            {...mixSlider}
            thumbValueText={mixText}
            className="[&_[data-slot=slider-range]]:bg-indigo-400"
          />
        </div>
      </CardContent>
    </Card>
  );
}
