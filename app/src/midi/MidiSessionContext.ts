import { createContext, useContext } from "react";
import type { MidiSession } from "./midi-session";

export const MidiSessionContext = createContext<Omit<MidiSession, "dispose"> | null>(null);

export function useMidiSession() {
  const session = useContext(MidiSessionContext);
  if (!session) throw new Error("MIDI controls require a MidiSessionProvider");
  return session;
}

export function useMidiLearn() {
  return useMidiSession().learn;
}
