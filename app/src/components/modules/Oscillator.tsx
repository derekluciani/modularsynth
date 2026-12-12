import React, { useEffect, useRef, useState, useMemo } from "react";
import { useAudioContext } from "../../context/AudioContext";
import { useAudioModule } from "../../audio/useAudioModule";
import { linearSlider, logarithmicSlider } from "../../midi/parameter";
import { useContinuousParameter } from "../../midi/useContinuousParameter";
import { DEFAULT_PATCH } from "../../audio/defaultPatch";
import { hasSequencePitch } from "../../audio/cableRules";
import { createOscillatorVoice } from "../../audio/sequencerAudio";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Slider } from "../ui/slider";
import { createEnumControl, parseShape, SHAPE_OPTIONS } from "../../audio/enumModulation";
import { ModulatedEnumSelect } from "./ModulatedEnumSelect";
import { Label } from "../ui/label";

interface OscillatorProps {
  id: string;
  name: string;
}

const pitchScale = logarithmicSlider({ min: 20, max: 3000 });
const levelScale = linearSlider({ min: 0, max: 1, step: 0.01 });

export const Oscillator: React.FC<OscillatorProps> = ({ id, name }) => {
  const { audioCtx, connections, isOscillatorTuningLocked } = useAudioContext();
  const tuningLocked = hasSequencePitch(connections, id);
  const defaultValues = DEFAULT_PATCH.modules[id];

  const {
    value: freq,
    setFromPatch: setFreqFromPatch,
    slider: pitchSlider,
  } = useContinuousParameter(
    {
      moduleId: id,
      moduleName: name,
      parameterId: "freq",
      label: "Pitch",
      scale: pitchScale,
      isLocked: () => isOscillatorTuningLocked(id),
    },
    typeof defaultValues?.freq === "number" ? defaultValues.freq : 440,
  );
  const [shape] = useState(() =>
    createEnumControl({
      initial: parseShape(defaultValues?.type) ?? "sine",
      options: SHAPE_OPTIONS,
      parse: parseShape,
    }),
  );
  const {
    value: level,
    setFromPatch: setLevelFromPatch,
    slider: levelSlider,
  } = useContinuousParameter(
    { moduleId: id, moduleName: name, parameterId: "level", label: "Level", scale: levelScale },
    typeof defaultValues?.level === "number" ? defaultValues.level : 0.5,
  );

  const [nodes, setNodes] = useState<ReturnType<typeof createOscillatorVoice> | null>(null);

  useEffect(() => {
    if (!audioCtx) return;
    const voice = createOscillatorVoice({
      context: audioCtx,
      frequency: freq,
      waveform: shape.getSnapshot().value,
      level,
    });
    const unbind = shape.bind((value) => {
      voice.osc.type = value;
    });
    setNodes(voice);
    return () => {
      unbind();
      voice.dispose();
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [audioCtx, shape]); // Only re-run if ctx changes (mount)

  // Handle parameter updates

  useEffect(() => {
    if (nodes && audioCtx) {
      nodes.knob.offset.setTargetAtTime(freq, audioCtx.currentTime, 0.01);
    }
  }, [freq, audioCtx, nodes]);

  useEffect(() => {
    if (nodes && audioCtx) {
      nodes.gain.gain.setTargetAtTime(level, audioCtx.currentTime, 0.01);
    }
  }, [level, audioCtx, nodes]);

  // Refs for state access in moduleDef without triggering re-memoization
  const freqRef = useRef(freq);
  const levelRef = useRef(level);

  useEffect(() => {
    freqRef.current = freq;
  }, [freq]);
  useEffect(() => {
    levelRef.current = level;
  }, [level]);

  // Memoize module definition to prevent infinite loops
  const moduleDef = useMemo(
    () =>
      nodes
        ? {
            type: "Oscillator" as const,
            inputs: {
              // FM modulation usually goes to frequency
              pitch: nodes.osc.frequency,
              level: nodes.gain.gain,
            },
            outputs: {
              output: nodes.output,
            },
            sequencePorts: nodes.sequencePorts,
            enumDestination: shape,
            params: {
              pitch: nodes.osc.frequency,
              level: nodes.gain.gain,
            },
            getState: () => ({
              freq: freqRef.current,
              type: shape.getManual(),
              level: levelRef.current,
            }),
            setState: ({ freq, type, level }: Record<string, unknown>) => {
              if (typeof freq === "number" && Number.isFinite(freq)) setFreqFromPatch(freq);
              shape.setManual(type);
              if (typeof level === "number" && Number.isFinite(level)) setLevelFromPatch(level);
            },
          }
        : null,
    [nodes, setFreqFromPatch, setLevelFromPatch, shape],
  );

  // Register module
  useAudioModule(id, moduleDef);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-zinc-100 flex justify-between items-center">
          <span>{name}</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Pitch */}
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <span className="leading-none select-none">Pitch</span>
            {/* Reserve room for the wrapped status without affecting the card's intrinsic width. */}
            <div className="grid flex-1 items-center text-right [contain:inline-size]">
              <span className={`col-start-1 row-start-1${tuningLocked ? "" : " invisible"}`}>
                Sequencer controlled
              </span>
              {!tuningLocked && (
                <span className="col-start-1 row-start-1">{Math.round(freq)} Hz</span>
              )}
            </div>
          </div>
          {tuningLocked ? (
            <div
              aria-hidden="true"
              data-slot="slider-track"
              className="pointer-events-none h-1.5 rounded-full bg-zinc-800 opacity-50"
            />
          ) : (
            <Slider {...pitchSlider} className="[&_.absolute]:bg-osc" />
          )}
        </div>

        {/* Level */}
        <div className="space-y-2">
          <div className="flex justify-between text-xs text-zinc-400">
            <Label>Level</Label>
            <span>{Math.round(level * 100)}%</span>
          </div>
          <Slider {...levelSlider} className="[&_.absolute]:bg-osc" />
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
