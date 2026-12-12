import { createInputPreference, createMappingStorage } from "./mapping-storage";
import { MidiInputs } from "./midi-inputs";
import { MidiLearn } from "./midi-learn";

export type MidiSession = {
  inputs: Pick<MidiInputs, "getSnapshot" | "subscribe" | "enable" | "select">;
  learn: Omit<MidiLearn, "selectInput" | "receive">;
  dispose: () => void;
};

export function createMidiSession(
  getStorage: Parameters<typeof createMappingStorage>[0] = () => window.localStorage,
): MidiSession {
  const learn = new MidiLearn(createMappingStorage(getStorage));
  // MidiInputs activates the profile before installing each attachment's CC handler.
  const inputs = new MidiInputs(
    { select: learn.selectInput, receive: learn.receive },
    createInputPreference(getStorage),
  );
  return { inputs, learn, dispose: inputs.dispose };
}
