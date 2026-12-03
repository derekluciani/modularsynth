import React, { useEffect, useRef, useState, useMemo } from "react";
import { useAudioContext } from "../../context/AudioContext";
import { useAudioModule } from "../../audio/useAudioModule";
import { linearSlider, logarithmicSlider } from "../../midi/parameter";
import { useContinuousParameter } from "../../midi/useContinuousParameter";
import { DEFAULT_PATCH } from "../../audio/defaultPatch";
import { hasSequencePitch } from "../../audio/patching";
import { createOscillatorVoice } from "../../audio/sequencerAudio";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Slider } from "../ui/slider";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Label } from "../ui/label";

interface OscillatorProps {
  id: string;
  name: string;
}

function isWaveform(value: unknown): value is Exclude<OscillatorType, "custom"> {
  return value === "sine" || value === "square" || value === "sawtooth" || value === "triangle";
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
  const [type, setType] = useState(isWaveform(defaultValues?.type) ? defaultValues.type : "sine");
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
      waveform: type,
      level,
    });
    setNodes(voice);
    return () => voice.dispose();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [audioCtx]); // Only re-run if ctx changes (mount)

  // Handle parameter updates
  useEffect(() => {
    if (nodes) {
      nodes.osc.type = type;
    }
  }, [type, nodes]);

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
  const typeRef = useRef(type);
  const levelRef = useRef(level);

  useEffect(() => {
    freqRef.current = freq;
  }, [freq]);
  useEffect(() => {
    typeRef.current = type;
  }, [type]);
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
            params: {
              pitch: nodes.osc.frequency,
              level: nodes.gain.gain,
            },
            getState: () => ({
              freq: freqRef.current,
              type: typeRef.current,
              level: levelRef.current,
            }),
            setState: ({ freq, type, level }: Record<string, unknown>) => {
              if (typeof freq === "number" && Number.isFinite(freq)) setFreqFromPatch(freq);
              if (isWaveform(type)) setType(type);
              if (typeof level === "number" && Number.isFinite(level)) setLevelFromPatch(level);
            },
          }
        : null,
    [nodes, setFreqFromPatch, setLevelFromPatch],
  );

  // Register module
  useAudioModule(id, moduleDef);

  return (
    <Card className="grow">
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

        {/* Shape */}
        <div className="space-y-2">
          <Label className="text-xs text-zinc-400">Shape</Label>
          <Select
            value={type}
            onValueChange={(value) => {
              if (isWaveform(value)) setType(value);
            }}
          >
            <SelectTrigger className="h-8 w-28 text-xs bg-zinc-950 border-zinc-800 text-zinc-100">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="bg-zinc-950 border-zinc-800 text-zinc-100">
              <SelectItem value="sine">Sine</SelectItem>
              <SelectItem value="square">Square</SelectItem>
              <SelectItem value="sawtooth">Sawtooth</SelectItem>
              <SelectItem value="triangle">Triangle</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </CardContent>
    </Card>
  );
};
