import type { EnvelopeGateIn, EnvelopeOut } from "./adsr";
import type { EnumDestination } from "./enumModulation";
import type { createRingMod } from "./ringMod";
import type { OscillatorId } from "./sequencerPattern";
import type { createSequencerTransport } from "./sequencerTransport";

export type SequenceOutput = "pitch" | "gate";
export type OscillatorSequencePorts = {
  kind: "oscillator";
  pitch: AudioParam;
  knobGain: AudioParam;
  gate: AudioParam;
  suppress: (suppressed: boolean) => void;
};

export type ModuleType =
  | "Sequencer"
  | "Oscillator"
  | "Filter"
  | "LFO"
  | "ADSR"
  | "Random"
  | "RingMod"
  | "Delay"
  | "Reverb"
  | "Amp"
  | "AudioOut"
  | "Distortion";

export interface AudioModuleRegistryItem {
  id: string;
  type: ModuleType;
  inputs: Record<string, AudioNode | AudioParam>;
  outputs: Record<string, AudioNode>;
  params: Record<string, AudioParam>;
  getState: () => Record<string, unknown>;
  setState: (state: Record<string, unknown>) => void;
  enumDestination?: EnumDestination;
  ringMod?: Pick<ReturnType<typeof createRingMod>, "connectModulator">;
  envelopeOutput?: EnvelopeOut;
  envelopeGateInput?: EnvelopeGateIn;
  envelopeInput?: AudioParam;
  sequencePorts?:
    | {
        kind: "source";
        connect: (route: {
          id: OscillatorId;
          output: SequenceOutput;
          destination: OscillatorSequencePorts;
        }) => () => void;
        connectEnvelopeGate: (id: OscillatorId, destination: EnvelopeGateIn) => () => void;
      }
    | OscillatorSequencePorts;
}

export interface Connection {
  id: string;
  sourceModuleId: string;
  sourceNodeName: string; // e.g., 'output'
  destModuleId: string;
  destInputName: string; // e.g., 'input' or 'frequency'
  isParam: boolean; // true if destination is an AudioParam
}

export interface SerializedConnection {
  sourceId: string;
  destId: string;
  sourceNode: string;
  destInput: string;
}

export interface Patch {
  name: string;
  patchID: number;
  modules: Record<string, Record<string, unknown>>;
  connections: SerializedConnection[];
}

export type RandomWorklet =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; output: GainNode; rate: AudioParam };

export interface AudioContextType {
  audioCtx: AudioContext | null;
  analyserNode: AnalyserNode | null;
  speakerOutput: GainNode | null;
  sequencer: ReturnType<typeof createSequencerTransport> | null;
  randomWorklet: RandomWorklet;
  patchLoadMessage: string | null;
  modules: Record<string, AudioModuleRegistryItem>;
  connections: Connection[];
  isOscillatorTuningLocked: (id: string) => boolean;
  registerModule: (id: string, data: AudioModuleRegistryItem) => void;
  unregisterModule: (id: string) => void;
  connect: (sourceId: string, sourceNode: string, destId: string, destInput: string) => boolean;
  disconnect: (connectionId: string) => void;
  resetConnections: () => void;
  restoreDefaultPatch: () => void;
  resumeContext: () => Promise<void>;
  selectPreset: (patch: Patch) => void;
  loadPatch: (input: File) => void;
}
