import { Play, Square } from "lucide-react";
import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { isBpm } from "../../audio/sequencerPattern";
import type { createSequencerTransport } from "../../audio/sequencerTransport";
import { useAudioContext } from "../../context/AudioContext";
import { useMidiLearn } from "../../midi/MidiSessionContext";
import { registerSequencerActions } from "../../midi/sequencerActions";
import { Button } from "../ui/button";
import { Card, CardContent } from "../ui/card";
import { Input } from "../ui/input";
import { ParameterGroup } from "./SequencerControls";
import { SequencerTrack } from "./SequencerTrack";
import "./Sequencer.css";

function SequencerCard({ sequencer }: { sequencer: ReturnType<typeof createSequencerTransport> }) {
  const { bpm, tracks, transport } = useSyncExternalStore(
    sequencer.subscribe,
    sequencer.getSnapshot,
  );
  const [bpmDraft, setBpmDraft] = useState<string | null>(null);
  const titleId = useId();
  const bpmId = useId();
  const playing = transport.kind === "playing";
  if (tracks.length === 0) return null;

  return (
    <Card
      role="region"
      aria-labelledby={titleId}
      className="rounded-[12px] py-6 text-zinc-100 shadow-none"
    >
      <CardContent className="sequencer space-y-4 px-3 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h2 id={titleId} className="text-lg leading-none font-semibold">
            Sequencer
          </h2>
          <ParameterGroup label="Transport">
            <div className="grid gap-2 text-xs leading-none text-zinc-400/75">
              <span aria-hidden="true">Play/Stop</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={playing ? "Stop" : "Play"}
                className="h-[34px] w-[82px] bg-zinc-950 text-zinc-300 hover:bg-zinc-800/20 data-[playing=true]:bg-zinc-900"
                data-playing={playing}
                onClick={() => {
                  if (playing) sequencer.stop();
                  else void sequencer.playFromScreen();
                }}
              >
                {playing ? (
                  <Square aria-hidden="true" className="size-3.5 fill-current" />
                ) : (
                  <Play aria-hidden="true" className="size-4 fill-current" />
                )}
              </Button>
            </div>
            <div className="grid gap-2 text-xs leading-none text-zinc-400/75">
              <label htmlFor={bpmId}>BPM</label>
              <Input
                id={bpmId}
                className="h-[34px] w-[82px] border-zinc-800 text-xs text-zinc-100 md:text-xs"
                type="number"
                min={30}
                max={300}
                value={bpmDraft ?? bpm}
                onChange={({ currentTarget }) => {
                  setBpmDraft(currentTarget.value);
                  if (isBpm(currentTarget.valueAsNumber))
                    sequencer.setBpm(currentTarget.valueAsNumber);
                }}
                onBlur={() => setBpmDraft(null)}
              />
            </div>
          </ParameterGroup>
        </header>
        {transport.kind === "stopped" && transport.needsAudio && (
          <p role="status" className="text-sm text-zinc-300">
            Select Play on screen to enable audio.
          </p>
        )}
        <div className="space-y-px">
          {tracks.map((track) => (
            <SequencerTrack key={track.id} track={track} sequencer={sequencer} />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

export function Sequencer() {
  const { sequencer } = useAudioContext();
  const model = useMidiLearn();
  useEffect(() => {
    if (sequencer) return registerSequencerActions({ model, sequencer });
  }, [model, sequencer]);
  return sequencer && <SequencerCard sequencer={sequencer} />;
}
