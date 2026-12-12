import { SEQUENCER_ID } from "../audio/sequencerPattern";
import type { createSequencerTransport } from "../audio/sequencerTransport";
import type { MidiLearn } from "./midi-learn";
import { createActionControl } from "./parameter";

export function registerSequencerActions({
  model,
  sequencer,
}: {
  model: Pick<MidiLearn, "register">;
  sequencer: Pick<ReturnType<typeof createSequencerTransport>, "play" | "stop">;
}) {
  const register = (parameterId: string, label: string, activate: () => void) =>
    model.register(
      createActionControl({
        options: { moduleId: SEQUENCER_ID, moduleName: "Sequencer", parameterId, label },
        activate,
      }),
    );
  const unregisterPlay = register("play", "Play", sequencer.play);
  const unregisterStop = register("stop", "Stop", sequencer.stop);
  return () => {
    unregisterPlay();
    unregisterStop();
  };
}
