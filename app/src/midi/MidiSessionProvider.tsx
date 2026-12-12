import { useLayoutEffect, useState, type ReactNode } from "react";
import { createMidiSession } from "./midi-session";
import { MidiSessionContext } from "./MidiSessionContext";

export function MidiSessionProvider({ children }: { children: ReactNode }) {
  const [session] = useState(createMidiSession);
  // Revoke pending access and detach on app unmount, not on panel close.
  // Cleanup resets the input model; StrictMode's effect replay leaves it ready for the next gesture.
  useLayoutEffect(() => session.dispose, [session]);
  return <MidiSessionContext.Provider value={session}>{children}</MidiSessionContext.Provider>;
}
