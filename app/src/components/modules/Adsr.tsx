import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  ADSR_CONTROLS,
  ADSR_ID,
  ADSR_NAME,
  createAdsrEnvelope,
  parseAdsrSettings,
} from "../../audio/adsr";
import type { AudioModuleRegistryItem } from "../../audio/types";
import { useAudioModule } from "../../audio/useAudioModule";
import { useAudioContext } from "../../context/AudioContext";
import { linearSlider, logarithmicSlider } from "../../midi/parameter";
import { useContinuousParameter } from "../../midi/useContinuousParameter";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Slider } from "../ui/slider";
import { HoldGate, type HoldGateHandle } from "./HoldGate";

function useAdsrParameter(parameterId: keyof typeof ADSR_CONTROLS) {
  const { min, max, label } = ADSR_CONTROLS[parameterId];
  const scale =
    parameterId === "sustain"
      ? linearSlider({ min, max, step: 0.01 })
      : logarithmicSlider({ min, max });
  return {
    label,
    ...useContinuousParameter(
      { moduleId: ADSR_ID, moduleName: ADSR_NAME, parameterId, label, scale },
      min,
    ),
  };
}

const formatSeconds = (seconds: number) =>
  seconds < 1
    ? `${Number((seconds * 1000).toPrecision(3))} ms`
    : `${Number(seconds.toPrecision(3))} s`;

export function Adsr() {
  const { audioCtx, resumeContext } = useAudioContext();
  const envelope = useMemo(() => (audioCtx ? createAdsrEnvelope(audioCtx) : null), [audioCtx]);
  const holdGate = useRef<HoldGateHandle>(null);
  const attack = useAdsrParameter("attack");
  const decay = useAdsrParameter("decay");
  const sustain = useAdsrParameter("sustain");
  const release = useAdsrParameter("release");
  const settings = useMemo(
    () => ({
      attack: attack.value,
      decay: decay.value,
      sustain: sustain.value,
      release: release.value,
    }),
    [attack.value, decay.value, sustain.value, release.value],
  );
  const settingsRef = useRef(settings);
  const setAttack = attack.setFromPatch;
  const setDecay = decay.setFromPatch;
  const setSustain = sustain.setFromPatch;
  const setRelease = release.setFromPatch;

  useEffect(() => {
    settingsRef.current = settings;
    envelope?.setSettings(settings);
  }, [envelope, settings]);

  const definition = useMemo((): Omit<AudioModuleRegistryItem, "id"> | null => {
    if (!envelope) return null;
    return {
      type: "ADSR",
      inputs: {},
      outputs: {},
      params: {},
      envelopeGateInput: envelope.gateIn,
      envelopeOutput: envelope.envelopeOut,
      getState: () => settingsRef.current,
      setState(input) {
        const next = parseAdsrSettings(input);
        holdGate.current?.cancel();
        envelope.reset(next);
        settingsRef.current = next;
        setAttack(next.attack);
        setDecay(next.decay);
        setSustain(next.sustain);
        setRelease(next.release);
      },
    };
  }, [envelope, setAttack, setDecay, setSustain, setRelease]);
  useAudioModule(ADSR_ID, definition);

  const setManualGate = useCallback(
    (open: boolean) => {
      envelope?.setManualGate(open);
      if (open)
        void resumeContext().catch((error) => console.error("Failed to resume audio:", error));
    },
    [envelope, resumeContext],
  );

  const sliders = [
    { ...attack, text: formatSeconds(attack.value) },
    { ...decay, text: formatSeconds(decay.value) },
    { ...sustain, text: `${Math.round(sustain.value * 100)}%` },
    { ...release, text: formatSeconds(release.value) },
  ];
  return (
    <Card className="[&_[data-slot=slider-range]]:bg-amp">
      <CardHeader className="flex items-center justify-between">
        <CardTitle className="text-zinc-100">{ADSR_NAME}</CardTitle>
        <CardAction>
          <HoldGate ref={holdGate} disabled={!envelope} onGateChange={setManualGate} />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        {sliders.map(({ label, text, slider }) => (
          <div key={label} className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
              <span className="leading-none select-none">{label}</span>
              <span>{text}</span>
            </div>
            <Slider {...slider} thumbValueText={text} />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
