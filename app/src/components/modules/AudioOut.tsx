import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useMemo,
  useSyncExternalStore,
} from "react";
import { useAudioContext } from "../../context/AudioContext";
import { useAudioModule } from "../../audio/useAudioModule";
import { dbToGain } from "../../audio/scales";
import { getLocalPreference, setLocalPreference } from "../../lib/local-preferences";
import { linearSlider } from "../../midi/parameter";
import { useContinuousParameter } from "../../midi/useContinuousParameter";
import { DEFAULT_PATCH } from "../../audio/defaultPatch";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Slider } from "../ui/slider";
import { Label } from "../ui/label";
import { Button } from "../ui/button";
import { Volume2, VolumeX } from "lucide-react";

interface AudioOutProps {
  id: string;
}

interface AudioOutState {
  volume?: number;
  pan?: number;
  isMuted?: boolean;
}

const volumeScale = linearSlider({ min: -60, max: 0, step: 0.5 });
const panScale = linearSlider({ min: -1, max: 1, step: 0.1 });

export const AudioOut: React.FC<AudioOutProps> = ({ id }) => {
  const { audioCtx, speakerOutput, resumeContext } = useAudioContext();
  const subscribeToAudio = useCallback(
    (notify: () => void) => {
      audioCtx?.addEventListener("statechange", notify);
      return () => audioCtx?.removeEventListener("statechange", notify);
    },
    [audioCtx],
  );
  const audioState = useSyncExternalStore(subscribeToAudio, () => audioCtx?.state);
  const defaultValues =
    (DEFAULT_PATCH.modules[id as keyof typeof DEFAULT_PATCH.modules] as unknown as AudioOutState) ||
    {};

  const {
    value: volume,
    setFromPatch: setVolumeFromPatch,
    slider: volumeSlider,
  } = useContinuousParameter(
    {
      moduleId: id,
      moduleName: "Audio Out",
      parameterId: "volume",
      label: "Master Volume",
      scale: volumeScale,
    },
    defaultValues.volume ?? -6,
  );
  const {
    value: pan,
    setFromPatch: setPanFromPatch,
    slider: panSlider,
  } = useContinuousParameter(
    { moduleId: id, moduleName: "Audio Out", parameterId: "pan", label: "Pan", scale: panScale },
    defaultValues.pan ?? 0,
  );
  const [muteMode, setMuteMode] = useState<"audible" | "live-muted" | "patch-muted">(
    defaultValues.isMuted ? "patch-muted" : "audible",
  );
  const isMuted = muteMode !== "audible";

  // State for showing the speaker play/pause explanation tooltip
  const [showSpeakerTooltip, setShowSpeakerTooltip] = useState(false);

  // Check tooltip visibility on mount and listen to dismissal events from the Load tooltip
  useEffect(() => {
    const isLoadDismissed = getLocalPreference("synth_tooltip_dismissed") === "true";
    const isSpeakerDismissed = getLocalPreference("speaker_tooltip_dismissed") === "true";
    if (isLoadDismissed && !isSpeakerDismissed) {
      setShowSpeakerTooltip(true);
    }

    const handleLoadTooltipDismissed = () => {
      const dismissed = getLocalPreference("speaker_tooltip_dismissed") === "true";
      if (!dismissed) {
        setShowSpeakerTooltip(true);
      }
    };

    window.addEventListener("load_tooltip_dismissed", handleLoadTooltipDismissed);
    return () => {
      window.removeEventListener("load_tooltip_dismissed", handleLoadTooltipDismissed);
    };
  }, []);

  // Helper to dismiss Speaker tooltip and store in localStorage
  const dismissSpeakerTooltip = () => {
    setShowSpeakerTooltip(false);
    setLocalPreference({ key: "speaker_tooltip_dismissed", value: "true" });
  };

  const [nodes, setNodes] = useState<{ panner: StereoPannerNode; gain: GainNode } | null>(null);
  const nodesRef = useRef<{ panner: StereoPannerNode; gain: GainNode } | null>(null);

  useEffect(() => {
    if (!audioCtx || !speakerOutput) return;

    const panner = audioCtx.createStereoPanner();
    const gain = audioCtx.createGain();
    panner.connect(gain).connect(speakerOutput);

    panner.pan.value = pan;
    gain.gain.value = isMuted ? 0 : dbToGain(volume);

    nodesRef.current = { panner, gain };
    setNodes({ panner, gain });

    return () => {
      // Do NOT close the context here, it is shared!
      // audioCtxRef.current?.close();

      if (nodesRef.current) {
        nodesRef.current.gain.disconnect(); // Corrected from outputGain to gain
        nodesRef.current.panner.disconnect();
      }
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [audioCtx, speakerOutput]);

  // Handle updates
  useEffect(() => {
    if (nodes && audioCtx) {
      nodes.panner.pan.setTargetAtTime(pan, audioCtx.currentTime, 0.01);
    }
  }, [pan, audioCtx, nodes]);

  useEffect(() => {
    // Restored mutes are already exact. A new ramp at the same audio time can
    // fade out from the previous level on WebKit instead of starting silent.
    if (nodes && audioCtx && muteMode !== "patch-muted") {
      const targetVol = muteMode === "live-muted" ? 0 : dbToGain(volume);
      nodes.gain.gain.setTargetAtTime(targetVol, audioCtx.currentTime, 0.01);
    }
  }, [volume, muteMode, audioCtx, nodes]);

  // Refs for state access in moduleDef
  const volumeRef = useRef(volume);
  const panRef = useRef(pan);
  const isMutedRef = useRef(isMuted);

  useEffect(() => {
    volumeRef.current = volume;
  }, [volume]);
  useEffect(() => {
    panRef.current = pan;
  }, [pan]);
  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  // Memoize module definition
  const moduleDef = useMemo(
    () =>
      nodes
        ? {
            type: "AudioOut" as const,
            inputs: {
              input: nodes.panner,
            },
            outputs: {}, // No outputs, it's the final destination
            params: {
              volume: nodes.gain.gain,
              pan: nodes.panner.pan,
            },
            getState: () => ({
              volume: volumeRef.current,
              pan: panRef.current,
              isMuted: isMutedRef.current,
            }),
            setState: (state: Record<string, unknown>) => {
              const { volume, pan, isMuted } = state;
              if (typeof volume === "number" && Number.isFinite(volume)) setVolumeFromPatch(volume);
              if (typeof pan === "number" && Number.isFinite(pan)) setPanFromPatch(pan);
              if (typeof isMuted === "boolean") {
                // A restored mute must already be silent when its cables reconnect.
                // The normal gain effect still smooths live volume and mute edits.
                if (isMuted) {
                  const now = nodes.gain.context.currentTime;
                  nodes.gain.gain.cancelScheduledValues(0);
                  nodes.gain.gain.setValueAtTime(0, now);
                }
                setMuteMode(isMuted ? "patch-muted" : "audible");
              }
            },
          }
        : null,
    [nodes, setVolumeFromPatch, setPanFromPatch],
  );

  // Register module
  useAudioModule(id, moduleDef);

  return (
    <Card className="shadow-lg shadow-black/50 gap-0">
      <CardHeader className="border-zinc-800 bg-zinc-950/50">
        <CardTitle className="text-zinc-100 flex justify-between items-center">
          <span>Speaker</span>
          <div className="relative">
            <Button
              variant="outline"
              size="icon-lg"
              className={`${isMuted ? "text-red-500" : "text-green-500"}`}
              onClick={() => {
                setMuteMode(isMuted ? "audible" : "live-muted");
                dismissSpeakerTooltip();
              }}
            >
              {isMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
            </Button>
            {showSpeakerTooltip && (
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  dismissSpeakerTooltip();
                }}
                className="absolute bottom-full right-0 mb-2 z-50 p-3 bg-zinc-900 border border-zinc-800 text-zinc-100 text-xs rounded-md shadow-2xl cursor-pointer hover:bg-zinc-850 transition-colors select-none w-64"
                role="tooltip"
              >
                {/* Arrow pointing down to the Speaker button */}
                <div className="absolute top-full right-4 w-0 h-0 border-l-[6px] border-l-transparent border-r-[6px] border-r-transparent border-t-[6px] border-t-zinc-800" />
                Fun Fact: There is no play/pause function on analog modular synths. The audio source
                is always playing. Use this button to mute/unmute.
              </div>
            )}
          </div>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6 pt-4">
        {(audioState === "suspended" || audioState === "interrupted") && (
          <Button
            variant="outline"
            size="sm"
            className="max-w-full whitespace-normal"
            onClick={() => {
              void resumeContext().catch((error) =>
                console.error("Failed to resume audio:", error),
              );
            }}
          >
            Start Audio
          </Button>
        )}
        {/* Volume */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-1 text-xs text-zinc-400">
            <Label className="wrap-anywhere">Master Volume</Label>
            <span className="min-w-[7ch] shrink-0 text-right whitespace-nowrap tabular-nums">
              {volume} dB
            </span>
          </div>
          <Slider {...volumeSlider} className="[&_.absolute]:bg-speaker" />
        </div>

        {/* Pan */}
        <div className="space-y-2">
          <div className="flex justify-between text-xs text-zinc-400">
            <Label>Pan</Label>
            <span>{pan.toFixed(2)}</span>
          </div>
          <Slider {...panSlider} className="[&_.absolute]:bg-speaker" />
        </div>
      </CardContent>
    </Card>
  );
};
