import React, { useEffect, useRef, useState, useMemo } from "react";
import { useAudioContext } from "../../context/AudioContext";
import { useAudioModule } from "../../audio/useAudioModule";
import { createFilterCutoffControl, FILTER_CUTOFF_MIN_HZ } from "../../audio/filterCutoff";
import { logarithmicSlider } from "../../midi/parameter";
import { useContinuousParameter } from "../../midi/useContinuousParameter";
import { DEFAULT_PATCH } from "../../audio/defaultPatch";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Slider } from "../ui/slider";
import {
  createEnumControl,
  parseFilterType,
  FILTER_TYPE_OPTIONS,
} from "../../audio/enumModulation";
import { ModulatedEnumSelect } from "./ModulatedEnumSelect";
import { Label } from "../ui/label";

interface FilterProps {
  id: string;
  name: string;
}

const cutoffScale = logarithmicSlider({ min: FILTER_CUTOFF_MIN_HZ, max: 20000 });
const resonanceScale = logarithmicSlider({ min: 0.1, max: 20 });

export const Filter: React.FC<FilterProps> = ({ id, name }) => {
  const { audioCtx } = useAudioContext();
  const defaultValues = DEFAULT_PATCH.modules[id];

  const {
    value: cutoff,
    setFromPatch: setCutoffFromPatch,
    slider: cutoffSlider,
  } = useContinuousParameter(
    { moduleId: id, moduleName: name, parameterId: "cutoff", label: "Cutoff", scale: cutoffScale },
    typeof defaultValues?.cutoff === "number" ? defaultValues.cutoff : 1000,
  );
  const {
    value: res,
    setFromPatch: setResFromPatch,
    slider: resonanceSlider,
  } = useContinuousParameter(
    {
      moduleId: id,
      moduleName: name,
      parameterId: "res",
      label: "Resonance",
      scale: resonanceScale,
    },
    typeof defaultValues?.res === "number" ? defaultValues.res : 1,
  );
  const [filterType] = useState(() =>
    createEnumControl({
      initial: parseFilterType(defaultValues?.type) ?? "lowpass",
      options: FILTER_TYPE_OPTIONS,
      parse: parseFilterType,
    }),
  );

  const [nodes, setNodes] = useState<{
    filter: BiquadFilterNode;
    cutoffControl: ReturnType<typeof createFilterCutoffControl>;
  } | null>(null);

  useEffect(() => {
    if (!audioCtx) return;

    const filter = audioCtx.createBiquadFilter();
    const unbind = filterType.bind((value) => {
      filter.type = value;
    });
    filter.Q.value = res;
    const cutoffControl = createFilterCutoffControl({ filter, initialCutoffHz: cutoff });
    setNodes({ filter, cutoffControl });

    return () => {
      unbind();
      cutoffControl.dispose();
      filter.disconnect();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [audioCtx, filterType]);

  useEffect(() => {
    nodes?.cutoffControl.setCutoff(cutoff);
  }, [cutoff, nodes]);

  useEffect(() => {
    if (nodes && audioCtx) {
      nodes.filter.Q.setTargetAtTime(res, audioCtx.currentTime, 0.01);
    }
  }, [res, audioCtx, nodes]);

  // Refs for state access in moduleDef
  const cutoffRef = useRef(cutoff);
  const resRef = useRef(res);

  useEffect(() => {
    cutoffRef.current = cutoff;
  }, [cutoff]);
  useEffect(() => {
    resRef.current = res;
  }, [res]);

  const moduleDef = useMemo(
    () =>
      nodes
        ? {
            type: "Filter" as const,
            inputs: {
              input: nodes.filter,
              cutoff: nodes.cutoffControl.modulationInput,
              resonance: nodes.filter.Q,
            },
            outputs: {
              output: nodes.filter,
            },
            params: {
              cutoff: nodes.cutoffControl.modulationInput,
              resonance: nodes.filter.Q,
            },
            enumDestination: filterType,
            getState: () => ({
              cutoff: cutoffRef.current,
              res: resRef.current,
              type: filterType.getManual(),
            }),
            setState: ({ cutoff, res, type }: Record<string, unknown>) => {
              if (typeof cutoff === "number" && Number.isFinite(cutoff)) setCutoffFromPatch(cutoff);
              if (typeof res === "number" && Number.isFinite(res)) setResFromPatch(res);
              filterType.setManual(type);
            },
          }
        : null,
    [nodes, setCutoffFromPatch, setResFromPatch, filterType],
  );

  useAudioModule(id, moduleDef);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-zinc-100 flex justify-between items-center">
          <span>{name}</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <div className="flex justify-between text-xs text-zinc-400">
            <Label>Cutoff</Label>
            <span>{Math.round(cutoff)} Hz</span>
          </div>
          <Slider {...cutoffSlider} className="[&_.absolute]:bg-filter" />
        </div>

        <div className="space-y-2">
          <div className="flex justify-between text-xs text-zinc-400">
            <Label>Resonance</Label>
            <span>{res.toFixed(2)}</span>
          </div>
          <Slider {...resonanceSlider} className="[&_.absolute]:bg-filter" />
        </div>

        <ModulatedEnumSelect
          control={filterType}
          moduleName={name}
          label="Type"
          options={FILTER_TYPE_OPTIONS}
        />
      </CardContent>
    </Card>
  );
};
