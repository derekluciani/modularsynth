import React, { useEffect, useRef, useMemo } from "react";
import type { AudioModuleRegistryItem } from "../../audio/types";
import { RANDOM_ID, RANDOM_LEVEL, RANDOM_OUTPUT, RANDOM_RATE } from "../../audio/patchLoad";
import { useAudioContext } from "../../context/AudioContext";
import { useAudioModule } from "../../audio/useAudioModule";
import { logarithmicSlider } from "../../midi/parameter";
import { useContinuousParameter } from "../../midi/useContinuousParameter";
import { DEFAULT_PATCH } from "../../audio/defaultPatch";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Slider } from "../ui/slider";
import { Label } from "../ui/label";

interface RandomProps {
  name: string;
}

const rateScale = logarithmicSlider({ min: 0.1, max: 20 });
const levelScale = logarithmicSlider({ min: 0.001, max: 1000, zero: true });

export const Random: React.FC<RandomProps> = ({ name }) => {
  const { audioCtx, randomWorklet } = useAudioContext();
  const { rate: defaultRate, level: defaultLevel } = DEFAULT_PATCH.modules[RANDOM_ID];

  const {
    value: rate,
    setFromPatch: setRateFromPatch,
    slider: rateSlider,
  } = useContinuousParameter(
    {
      moduleId: RANDOM_ID,
      moduleName: name,
      parameterId: RANDOM_RATE,
      label: "Rate",
      scale: rateScale,
    },
    typeof defaultRate === "number" ? defaultRate : 1,
  );
  const {
    value: level,
    setFromPatch: setLevelFromPatch,
    slider: levelSlider,
  } = useContinuousParameter(
    {
      moduleId: RANDOM_ID,
      moduleName: name,
      parameterId: RANDOM_LEVEL,
      label: "Level",
      scale: levelScale,
    },
    typeof defaultLevel === "number" ? defaultLevel : 0.5,
  );

  useEffect(() => {
    if (randomWorklet.kind === "ready" && audioCtx) {
      randomWorklet.rate.setTargetAtTime(rate, audioCtx.currentTime, 0.01);
    }
  }, [rate, audioCtx, randomWorklet]);

  useEffect(() => {
    if (randomWorklet.kind === "ready" && audioCtx) {
      randomWorklet.output.gain.setTargetAtTime(level, audioCtx.currentTime, 0.01);
    }
  }, [level, audioCtx, randomWorklet]);

  // Refs for state access in moduleDef
  const rateRef = useRef(rate);
  const levelRef = useRef(level);

  useEffect(() => {
    rateRef.current = rate;
  }, [rate]);
  useEffect(() => {
    levelRef.current = level;
  }, [level]);

  // Controls are usable even when the processor has not registered its audio ports.
  const moduleDef = useMemo(
    (): Omit<AudioModuleRegistryItem, "id"> => ({
      type: "Random",
      inputs: randomWorklet.kind === "ready" ? { [RANDOM_RATE]: randomWorklet.rate } : {},
      outputs: randomWorklet.kind === "ready" ? { [RANDOM_OUTPUT]: randomWorklet.output } : {},
      params:
        randomWorklet.kind === "ready"
          ? { [RANDOM_RATE]: randomWorklet.rate, [RANDOM_LEVEL]: randomWorklet.output.gain }
          : {},
      getState: () => ({ rate: rateRef.current, level: levelRef.current }),
      setState: (state) => {
        if (typeof state.rate === "number" && Number.isFinite(state.rate))
          setRateFromPatch(state.rate);
        if (typeof state.level === "number" && Number.isFinite(state.level))
          setLevelFromPatch(state.level);
      },
    }),
    [randomWorklet, setRateFromPatch, setLevelFromPatch],
  );

  useAudioModule(RANDOM_ID, moduleDef);

  return (
    <Card className="grow">
      <CardHeader className="pb-3">
        <CardTitle className="text-zinc-100 flex justify-between items-center">
          <span>{name}</span>
          {/* <div className="w-2 h-2 rounded-full bg-stone-500 shadow-[0_0_8px_rgba(236,72,153,0.6)]" /> */}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {randomWorklet.kind === "loading" && (
          <div className="text-zinc-400 text-xs">Processor loading…</div>
        )}
        {randomWorklet.kind === "failed" && (
          <div className="text-red-400 text-xs">Random audio is unavailable. Reload to retry.</div>
        )}

        <div className="space-y-2">
          <div className="flex justify-between text-xs text-zinc-400">
            <Label>Rate</Label>
            <span>{rate.toFixed(2)} Hz</span>
          </div>
          <Slider {...rateSlider} className="[&_.absolute]:bg-rand" />
        </div>

        <div className="space-y-2">
          <div className="flex justify-between text-xs text-zinc-400">
            <Label>Level</Label>
            <span>{level === 0 ? "0" : level < 1 ? level.toFixed(3) : Math.round(level)}</span>
          </div>
          <Slider {...levelSlider} className="[&_.absolute]:bg-rand" />
        </div>
      </CardContent>
    </Card>
  );
};
