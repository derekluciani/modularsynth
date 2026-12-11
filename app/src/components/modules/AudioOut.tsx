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
  const { audioCtx, analyserNode, resumeContext } = useAudioContext();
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
  const [isMuted, setIsMuted] = useState(defaultValues.isMuted ?? false);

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
    if (!audioCtx) return;

    // Create nodes
    const panner = audioCtx.createStereoPanner();
    const gain = audioCtx.createGain();

    // Connect graph: Input -> Panner -> Gain -> Analyser -> Destination
    panner.connect(gain);

    if (analyserNode) {
      gain.connect(analyserNode);
    } else {
      gain.connect(audioCtx.destination);
    }

    // Initial values
    panner.pan.value = pan;
    gain.gain.value = dbToGain(volume);

    // Connect graph: Input -> Panner -> Gain -> Destination
    // Connect graph: Input -> Panner -> Gain -> Analyser (which goes to Destination)
    // If we have access to the global analyser via context, we should use it.
    // However, the analyser is on the context object, but we need to access it here.
    // We can get it from useAudioContext().

    // We need to access the analyserNode from the hook, but it might not be in the destructured vars yet.
    // Let's update the destructuring first.

    // Wait, I can't update the destructuring here. I need to do it in a separate edit or assume I'll do it.
    // Actually, I should have updated the destructuring first.
    // But I can access it via audioCtx if I had attached it, but I didn't.
    // I added it to the context VALUE.

    // So I need to update the component to get 'analyserNode' from useAudioContext.

    // This tool call is for the connection logic. I will assume 'analyserNode' is available in scope
    // and I will update the destructuring in the next step or I should have done it in one go.
    // I'll do the destructuring update first in a separate tool call to be safe, or just do a multi-replace.

    // Let's use multi-replace for AudioOut.tsx to do both.
    // Aborting this single replace to use multi-replace.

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
  }, [audioCtx]);

  // Handle updates
  useEffect(() => {
    if (nodes && audioCtx) {
      nodes.panner.pan.setTargetAtTime(pan, audioCtx.currentTime, 0.01);
    }
  }, [pan, audioCtx, nodes]);

  useEffect(() => {
    if (nodes && audioCtx) {
      const targetVol = isMuted ? 0 : dbToGain(volume);
      nodes.gain.gain.setTargetAtTime(targetVol, audioCtx.currentTime, 0.01);
    }
  }, [volume, isMuted, audioCtx, nodes]);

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
              const s = state as unknown as AudioOutState;
              if (typeof s.volume === "number" && Number.isFinite(s.volume))
                setVolumeFromPatch(s.volume);
              if (typeof s.pan === "number" && Number.isFinite(s.pan)) setPanFromPatch(s.pan);
              if (s.isMuted !== undefined) setIsMuted(s.isMuted);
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
                setIsMuted(!isMuted);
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
        <Button
          variant="outline"
          size="sm"
          disabled={audioState !== "suspended" && audioState !== "interrupted"}
          onClick={() => {
            void resumeContext().catch((error) => console.error("Failed to resume audio:", error));
          }}
        >
          {audioState === "running" ? "Audio running" : "Start Audio"}
        </Button>
        {/* Volume */}
        <div className="space-y-2">
          <div className="flex justify-between text-xs text-zinc-400">
            <Label>Master Volume</Label>
            <span>{volume} dB</span>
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
