import React, { useEffect, useRef, useState, useMemo } from "react";
import { useAudioContext } from "../../context/AudioContext";
import { useAudioModule } from "../../audio/useAudioModule";
import { logarithmicSlider } from "../../midi/parameter";
import { useContinuousParameter } from "../../midi/useContinuousParameter";
import { DEFAULT_PATCH } from "../../audio/defaultPatch";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Slider } from "../ui/slider";
import { createEnumControl, parseShape, SHAPE_OPTIONS } from "../../audio/enumModulation";
import { ModulatedEnumSelect } from "./ModulatedEnumSelect";
import { Label } from "../ui/label";

interface LFOProps {
  id: string;
  name: string;
}

const rateScale = logarithmicSlider({ min: 0.1, max: 12 });
const amountScale = logarithmicSlider({ min: 0.001, max: 1000, zero: true });

export const LFO: React.FC<LFOProps> = ({ id, name }) => {
  const { audioCtx } = useAudioContext();
  const defaultValues = DEFAULT_PATCH.modules[id];

  const {
    value: freq,
    setFromPatch: setFreqFromPatch,
    slider: rateSlider,
  } = useContinuousParameter(
    { moduleId: id, moduleName: name, parameterId: "freq", label: "Rate", scale: rateScale },
    typeof defaultValues?.freq === "number" ? defaultValues.freq : 1,
  );
  const {
    value: amount,
    setFromPatch: setAmountFromPatch,
    slider: amountSlider,
  } = useContinuousParameter(
    { moduleId: id, moduleName: name, parameterId: "amount", label: "Amount", scale: amountScale },
    typeof defaultValues?.amount === "number" ? defaultValues.amount : 0.5,
  );
  const [shape] = useState(() =>
    createEnumControl({
      initial: parseShape(defaultValues?.type) ?? "sine",
      options: SHAPE_OPTIONS,
      parse: parseShape,
    }),
  );

  const [nodes, setNodes] = useState<{
    osc: OscillatorNode;
    gain: GainNode;
  } | null>(null);

  useEffect(() => {
    if (!audioCtx) return;

    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();

    const unbind = shape.bind((value) => {
      osc.type = value;
    });
    osc.frequency.value = freq;
    gain.gain.value = amount;

    // Connect internal graph
    osc.connect(gain);
    osc.start();

    setNodes({ osc, gain });

    return () => {
      unbind();
      osc.stop();
      osc.disconnect();
      gain.disconnect();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [audioCtx, shape]);

  useEffect(() => {
    if (nodes && audioCtx) {
      nodes.osc.frequency.setTargetAtTime(freq, audioCtx.currentTime, 0.01);
    }
  }, [freq, audioCtx, nodes]);

  useEffect(() => {
    if (nodes && audioCtx) {
      nodes.gain.gain.setTargetAtTime(amount, audioCtx.currentTime, 0.01);
    }
  }, [amount, audioCtx, nodes]);

  // Refs for state access in moduleDef
  const freqRef = useRef(freq);
  const amountRef = useRef(amount);

  useEffect(() => {
    freqRef.current = freq;
  }, [freq]);
  useEffect(() => {
    amountRef.current = amount;
  }, [amount]);

  const moduleDef = useMemo(
    () =>
      nodes
        ? {
            type: "LFO" as const,
            inputs: {
              frequency: nodes.osc.frequency,
            },
            outputs: {
              output: nodes.gain,
            },
            params: {
              frequency: nodes.osc.frequency,
              amount: nodes.gain.gain,
            },
            enumDestination: shape,
            getState: () => ({
              freq: freqRef.current,
              amount: amountRef.current,
              type: shape.getManual(),
            }),
            setState: ({ freq, amount, type }: Record<string, unknown>) => {
              if (typeof freq === "number" && Number.isFinite(freq)) setFreqFromPatch(freq);
              if (typeof amount === "number" && Number.isFinite(amount)) setAmountFromPatch(amount);
              shape.setManual(type);
            },
          }
        : null,
    [nodes, setFreqFromPatch, setAmountFromPatch, shape],
  );
  useAudioModule(id, moduleDef);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-zinc-100 flex justify-between items-center relative z-10 min-h-6">
          <span className="truncate">{name}</span>
          <div
            className="w-1 h-1 rounded-full bg-zinc-200 shrink-0"
            style={{
              animation: `pulse-led ${freq > 0 ? Math.min(1 / freq, 60) : 0}s infinite ease-in-out`,
            }}
          />
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <div className="flex justify-between text-xs text-zinc-400">
            <Label>Rate</Label>
            <span>{freq.toFixed(2)} Hz</span>
          </div>
          <Slider {...rateSlider} className="[&_.absolute]:bg-lfo" />
        </div>

        <div className="space-y-2">
          <div className="flex justify-between text-xs text-zinc-400">
            <Label>Amount</Label>
            <span>{amount === 0 ? "0" : amount < 1 ? amount.toFixed(3) : Math.round(amount)}</span>
          </div>
          <Slider {...amountSlider} className="[&_.absolute]:bg-lfo" />
        </div>

        <ModulatedEnumSelect
          control={shape}
          moduleName={name}
          label="Shape"
          options={SHAPE_OPTIONS}
        />
      </CardContent>
    </Card>
  );
};
