import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  createReverb,
  isReverbStyle,
  parseReverbSettings,
  REVERB_CONTROLS,
  REVERB_DEFAULTS,
  REVERB_ID,
  REVERB_NAME,
  REVERB_STYLES,
} from "../../audio/reverb";
import type { AudioModuleRegistryItem } from "../../audio/types";
import { useAudioModule } from "../../audio/useAudioModule";
import { useAudioContext } from "../../context/AudioContext";
import { linearSlider } from "../../midi/parameter";
import { useContinuousParameter } from "../../midi/useContinuousParameter";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Label } from "../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Slider } from "../ui/slider";

function useReverbParameter(parameterId: keyof typeof REVERB_CONTROLS) {
  const { label, ...range } = REVERB_CONTROLS[parameterId];
  return {
    label,
    ...useContinuousParameter(
      {
        moduleId: REVERB_ID,
        moduleName: REVERB_NAME,
        parameterId,
        label,
        scale: linearSlider(range),
      },
      REVERB_DEFAULTS[parameterId],
    ),
  };
}

export function Reverb() {
  const { audioCtx } = useAudioContext();
  const styleId = useId();
  const [style, setStyle] = useState(REVERB_DEFAULTS.style);
  const decay = useReverbParameter("decay");
  const mix = useReverbParameter("mix");
  const preDelay = useReverbParameter("preDelay");
  const tone = useReverbParameter("tone");
  const [graph, setGraph] = useState<ReturnType<typeof createReverb> | null>(null);
  const settingsRef = useRef(REVERB_DEFAULTS);

  useEffect(() => {
    if (!audioCtx) return;
    const nodes = createReverb(audioCtx, settingsRef.current);
    // oxlint-disable-next-line react/set-state-in-effect -- Register the Web Audio nodes after creating them.
    setGraph(nodes);
    return () => nodes.dispose();
  }, [audioCtx]);

  useEffect(() => {
    const settings = {
      style,
      decay: decay.value,
      mix: mix.value,
      preDelay: preDelay.value,
      tone: tone.value,
    };
    settingsRef.current = settings;
    graph?.setSettings(settings);
  }, [decay.value, graph, mix.value, preDelay.value, style, tone.value]);

  const setDecay = decay.setFromPatch;
  const setMix = mix.setFromPatch;
  const setPreDelay = preDelay.setFromPatch;
  const setTone = tone.setFromPatch;
  const definition = useMemo((): Omit<AudioModuleRegistryItem, "id"> | null => {
    if (!graph) return null;
    return {
      type: "Reverb",
      inputs: { input: graph.input },
      outputs: { output: graph.output },
      params: {},
      getState: () => settingsRef.current,
      setState(input) {
        const settings = parseReverbSettings(input);
        settingsRef.current = settings;
        setStyle(settings.style);
        setDecay(settings.decay);
        setMix(settings.mix);
        setPreDelay(settings.preDelay);
        setTone(settings.tone);
      },
    };
  }, [graph, setDecay, setMix, setPreDelay, setTone]);
  useAudioModule(REVERB_ID, definition);

  const sliders = [
    { ...decay, text: `${decay.value.toFixed(1)} s` },
    { ...mix, text: `${Math.round(mix.value * 100)}%` },
    { ...preDelay, text: `${Math.round(preDelay.value)} ms` },
    { ...tone, text: `${Math.round(tone.value * 100)}%` },
  ];
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-zinc-100">{REVERB_NAME}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor={styleId} className="text-xs text-zinc-400">
            Style
          </Label>
          <Select
            value={style}
            onValueChange={(value) => {
              if (isReverbStyle(value)) setStyle(value);
            }}
          >
            <SelectTrigger
              id={styleId}
              aria-label="Reverb Style"
              size="sm"
              className="w-full bg-zinc-950 border-zinc-800 text-zinc-100 focus-visible:ring-zinc-500"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="bg-zinc-950 border-zinc-800 text-zinc-100">
              {REVERB_STYLES.map((option) => (
                <SelectItem key={option} value={option}>
                  {option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {sliders.map(({ label, text, slider }) => (
          <div key={label} className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
              <span className="leading-none select-none">{label}</span>
              <span>{text}</span>
            </div>
            <Slider
              {...slider}
              thumbValueText={text}
              className="[&_[data-slot=slider-range]]:bg-delay"
            />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
