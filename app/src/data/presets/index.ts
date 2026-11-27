import basicPatch from "./Basic Patch.json";
import upsideDown from "./Upside Down.json";
import drive from "./Drive.json";
import mindScan from "./Mind Scan.json";
// import drone from './Drone.json';
import onTheRun from "./On The Run.json";
import melodyAndDrone from "./Melody + Drone.json";
import type { Patch } from "../../audio/types";

export const defaultPresets: readonly Patch[] = [
  basicPatch,
  upsideDown,
  mindScan,
  drive,
  onTheRun,
  melodyAndDrone,
];
