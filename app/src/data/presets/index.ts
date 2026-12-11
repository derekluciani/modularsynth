import basicPatch from "./Basic Patch.json";
import upsideDown from "./Upside Down.json";
import drive from "./Drive.json";
import mindScan from "./Mind Scan.json";
// import drone from './Drone.json';
import onTheRun from "./On The Run.json";
import melodyAndDrone from "./Melody + Drone.json";
import { ADSR_ENVELOPE_OUT, ADSR_ID, AMP_ENVELOPE_IN, parseAdsrSettings } from "../../audio/adsr";
import { REVERB_DEFAULTS, REVERB_ID } from "../../audio/reverb";
import type { Patch } from "../../audio/types";

const basicPatchWithAdsr: Patch = {
  ...basicPatch,
  name: "Basic Patch + ADSR",
  patchID: 1796615753258,
  modules: {
    ...basicPatch.modules,
    [ADSR_ID]: parseAdsrSettings({ attack: 0.01, decay: 0.1, sustain: 0.7, release: 0.2 }),
  },
  connections: [
    ...basicPatch.connections,
    { sourceId: ADSR_ID, sourceNode: ADSR_ENVELOPE_OUT, destId: "amp", destInput: AMP_ENVELOPE_IN },
  ],
};

export const defaultPresets: readonly Patch[] = [
  basicPatch,
  basicPatchWithAdsr,
  upsideDown,
  mindScan,
  drive,
  onTheRun,
  melodyAndDrone,
].map((preset) => ({
  ...preset,
  modules: { ...preset.modules, [REVERB_ID]: { ...REVERB_DEFAULTS } },
}));
