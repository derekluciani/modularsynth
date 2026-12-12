import { useRef, useState, type RefObject } from "react";
import { useAudioContext } from "../context/AudioContext";
import {
  discoverPatchSources,
  discoverPatchDestinations,
  getModule,
  inspectCable,
  SEQUENCE_PITCH_INPUT,
  SEQUENCE_OUTPUTS,
  type EnumCableRejection,
} from "../audio/cableRules";
import { ADSR_GATE_IN, ADSR_ID, ADSR_NAME, AMP_ENVELOPE_IN } from "../audio/adsr";
import { oscillatorLabel, SEQUENCER_ID } from "../audio/sequencerPattern";
import { RING_MOD_ID, RING_MOD_INPUTS, RING_MOD_NAME } from "../audio/ringMod";
import { REVERB_ID, REVERB_INPUT, REVERB_NAME } from "../audio/reverb";
import { DrawerClose, DrawerContent, DrawerTitle } from "./ui/drawer";
import { PanelCloseButton } from "./ui/panel-close-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SelectGroup,
  SelectLabel,
} from "./ui/select";
import { Button } from "./ui/button";
import { Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog";

const enumCableMessages = {
  "unsupported-source": "Shape and Type can only be modulated by LFO or Random outputs.",
  occupied: "Remove the existing cable from this destination first.",
  loop: "LFO Shape modulation cannot form a loop.",
} satisfies Record<EnumCableRejection, string>;
const sourceLabel = (id: string, port: string) => {
  if (id === SEQUENCER_ID) {
    const output = SEQUENCE_OUTPUTS.find(({ name }) => name === port);
    if (!output) return `Sequencer → ${port}`;
    const label =
      output.kind === "track-gate"
        ? `${oscillatorLabel(output.track)} Gate`
        : output.output === "pitch"
          ? "Pitch"
          : "Gate";
    return `Sequencer → ${label}`;
  }
  if (id === RING_MOD_ID) return `${RING_MOD_NAME} → Audio Out`;
  if (id === REVERB_ID) return `${REVERB_NAME} → Audio Out`;
  if (id === ADSR_ID) return `${ADSR_NAME} → Envelope Out`;
  return id;
};
const destinationName = (id: string, port: string) => {
  if (id === RING_MOD_ID) return RING_MOD_NAME;
  if (id === REVERB_ID) return REVERB_NAME;
  if (id === ADSR_ID) return ADSR_NAME;
  if (id === "amp" && port === AMP_ENVELOPE_IN) return "Amp";
  return id;
};
const ringModInputs = new Map(Object.entries(RING_MOD_INPUTS));
const destinationPortLabel = (id: string, port: string) => {
  if (id === RING_MOD_ID) return ringModInputs.get(port) ?? port;
  if (id === REVERB_ID) return REVERB_INPUT;
  if (port === ADSR_GATE_IN) return "Gate In";
  if (port === AMP_ENVELOPE_IN) return "Envelope In";
  return port;
};

function menuLabel({ id, name = id, port }: { id: string; name?: string; port?: string }) {
  const label = id === RING_MOD_ID ? "ring" : name;
  return (port ? `${label} ${port}` : label).toLowerCase();
}

export function PatchBay({
  open,
  triggerRef,
  closeRef,
  appCovered,
  maxWidth,
}: {
  open: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  closeRef: RefObject<HTMLButtonElement | null>;
  appCovered: boolean;
  maxWidth: number;
}) {
  const { modules, connections, connect, disconnect } = useAudioContext();
  const body = useRef<HTMLDivElement>(null);
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);

  const [selectedSourceId, setSelectedSourceId] = useState<string>("");
  const [selectedDestId, setSelectedDestId] = useState<string>("");
  const [selectedDestInput, setSelectedDestInput] = useState<string>("");

  // Alert Dialog State
  const [isAlertOpen, setIsAlertOpen] = useState(false);
  const [alertContent, setAlertContent] = useState({
    title: "",
    description: "",
    blocking: false,
  });
  const [pendingConnection, setPendingConnection] = useState<{
    sourceId: string;
    sourceNode: string;
    destId: string;
    destInput: string;
  } | null>(null);

  const sourceOptions = Object.values(modules).flatMap((mod) =>
    discoverPatchSources(mod).map((node) => ({
      id: mod.id,
      node,
      label: menuLabel({
        id: mod.id,
        name: mod.id === REVERB_ID ? REVERB_NAME : sourceLabel(mod.id, node),
      }),
    })),
  );

  const destinationsFor = (source: string, destId: string) => {
    const dest = getModule(modules, destId);
    if (!dest) return [];
    if (!source) return discoverPatchDestinations(dest, undefined);
    const [sourceId, name] = source.split(":");
    const module = getModule(modules, sourceId);
    return discoverPatchDestinations(dest, module ? { module, name } : null);
  };
  const destinationOptions = Object.keys(modules).flatMap((id) => {
    const ports = destinationsFor(selectedSourceId, id);
    const singleModulePort = ports.filter(({ group }) => group === "module").length === 1;
    return ports.map(({ name: input, group, isEnum }) => ({
      id,
      input,
      group,
      isEnum,
      label: menuLabel({
        id,
        name: destinationName(id, input),
        // Keep the short legacy labels for existing single-input modules.
        port:
          group === "module" && singleModulePort && id !== REVERB_ID
            ? undefined
            : input === SEQUENCE_PITCH_INPUT
              ? "Sequence Pitch"
              : destinationPortLabel(id, input),
      }),
    }));
  });
  const selectedDestination = destinationOptions.find(
    ({ id, input }) => id === selectedDestId && input === selectedDestInput,
  );
  const destInputs = destinationOptions.filter(({ group }) => group === "module");
  const destParams = destinationOptions.filter(({ group }) => group === "parameter");

  const handleConnect = () => {
    if (!selectedSourceId || !selectedDestination) return;

    const [sourceId, sourceNode] = selectedSourceId.split(":");
    const sourceModule = getModule(modules, sourceId);
    const destModule = getModule(modules, selectedDestId);
    if (!sourceModule || !destModule) return;
    const route = inspectCable(
      {
        sourceModule,
        sourceNodeName: sourceNode,
        destModule,
        destInputName: selectedDestInput,
      },
      connections,
    );
    if (route.kind !== "ready") {
      if (route.kind === "rejected" && route.reason !== "incompatible") {
        setAlertContent({
          title: "Patch not added",
          description: enumCableMessages[route.reason],
          blocking: true,
        });
        setIsAlertOpen(true);
      }
      return;
    }

    // Check for risky connections
    const isOscSource = sourceId.startsWith("osc-");
    const isAmpOrSpeakerDest = selectedDestId === "amp" || selectedDestId === "speaker";
    const isAudioInput = selectedDestination.group === "module";

    const isLfoOrRandomSource = sourceId.startsWith("lfo-") || sourceId === "random";
    const isGainParamDest = ["gain", "level", "volume"].includes(selectedDestInput);

    if (isOscSource && isAmpOrSpeakerDest && isAudioInput) {
      setAlertContent({
        title: "Warning",
        description:
          "Connecting the raw tone of an Oscillator directly to the Amp or Speaker can result in extreme volume levels. Either turn down the gain/volume levels before connecting the patch or consider adding a Filter module to reduce some of the Oscillator frequencies.",
        blocking: false,
      });
      setPendingConnection({
        sourceId,
        sourceNode,
        destId: selectedDestId,
        destInput: selectedDestInput,
      });
      setIsAlertOpen(true);
      return;
    }

    if (isLfoOrRandomSource && isGainParamDest) {
      setAlertContent({
        title: "Warning",
        description:
          "Modulation of any Gain/Volume parameter can result in extreme volume levels. Consider turning down the existing levels before connecting the patch.",
        blocking: false,
      });
      setPendingConnection({
        sourceId,
        sourceNode,
        destId: selectedDestId,
        destInput: selectedDestInput,
      });
      setIsAlertOpen(true);
      return;
    }

    // Safe connection
    if (connect(sourceId, sourceNode, selectedDestId, selectedDestInput)) resetSelection();
  };

  const confirmConnection = () => {
    if (pendingConnection) {
      const { sourceId, sourceNode, destId, destInput } = pendingConnection;
      if (connect(sourceId, sourceNode, destId, destInput)) resetSelection();
    }
    setPendingConnection(null);
    setIsAlertOpen(false);
  };

  const cancelConnection = () => {
    setPendingConnection(null);
    setIsAlertOpen(false);
  };

  const resetSelection = () => {
    setSelectedSourceId("");
    setSelectedDestId("");
    setSelectedDestInput("");
  };

  const isSelfPatch =
    !selectedDestination?.isEnum &&
    selectedDestId !== "" &&
    selectedSourceId.split(":")[0] === selectedDestId;

  return (
    <DrawerContent
      open={open}
      loopFocus={appCovered}
      initialFocusRef={closeRef}
      returnFocusRef={triggerRef}
      className="w-full border-zinc-800 bg-zinc-950 text-zinc-100 shadow-lg"
      style={{ maxWidth }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 p-4">
        <DrawerTitle className="text-lg font-semibold">Connect modules</DrawerTitle>
        <DrawerClose asChild>
          <PanelCloseButton ref={closeRef} aria-label="Close Connect modules" />
        </DrawerClose>
      </div>
      <div
        ref={body}
        data-slot="patch-bay-body"
        className="min-h-0 space-y-6 overflow-y-auto overscroll-contain p-4"
      >
        {/* New Connection Controls */}
        <div className="grid gap-4">
          <div className="flex flex-col">
            <label htmlFor="patch-source" className="text-xs font-medium text-zinc-400 mb-2">
              Source
            </label>
            <Select
              value={selectedSourceId}
              onValueChange={(val) => {
                setSelectedSourceId(val);
                if (
                  !destinationsFor(val, selectedDestId).some(
                    ({ name }) => name === selectedDestInput,
                  )
                ) {
                  setSelectedDestId("");
                  setSelectedDestInput("");
                }
              }}
            >
              <SelectTrigger
                id="patch-source"
                ref={sourceTrigger}
                className="w-full min-w-0 bg-zinc-950 border-zinc-800 text-zinc-200 focus-visible:ring-zinc-500"
              >
                <SelectValue placeholder="Select..." />
              </SelectTrigger>
              <SelectContent className="bg-zinc-950 border-zinc-800 text-zinc-200 max-h-[min(25rem,var(--radix-select-content-available-height))]">
                {sourceOptions.map((opt) => (
                  <SelectItem key={`${opt.id}:${opt.node}`} value={`${opt.id}:${opt.node}`}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col">
            <label htmlFor="patch-destination" className="text-xs font-medium text-zinc-400 mb-2">
              Destination
            </label>
            <Select
              value={selectedDestId ? `${selectedDestId}:${selectedDestInput}` : ""}
              onValueChange={(val) => {
                const [modId, inputName] = val.split(":");
                setSelectedDestId(modId);
                setSelectedDestInput(inputName);
              }}
            >
              <SelectTrigger
                id="patch-destination"
                className="w-full min-w-0 bg-zinc-950 border-zinc-800 text-zinc-200 focus-visible:ring-zinc-500"
              >
                <SelectValue placeholder="Select..." />
              </SelectTrigger>
              <SelectContent className="bg-zinc-950 border-zinc-800 text-zinc-200 max-h-[min(25rem,var(--radix-select-content-available-height))]">
                {destInputs.length > 0 && (
                  <SelectGroup>
                    <SelectLabel>Module</SelectLabel>
                    {destInputs.map((opt) => (
                      <SelectItem key={`${opt.id}:${opt.input}`} value={`${opt.id}:${opt.input}`}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                )}
                {destParams.length > 0 && (
                  <SelectGroup>
                    <SelectLabel>Parameter</SelectLabel>
                    {destParams.map((opt) => (
                      <SelectItem key={`${opt.id}:${opt.input}`} value={`${opt.id}:${opt.input}`}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                )}
              </SelectContent>
            </Select>
          </div>

          <Button
            ref={addButton}
            onClick={handleConnect}
            disabled={!selectedSourceId || !selectedDestination || isSelfPatch}
            className="bg-zinc-100 text-zinc-900 hover:bg-zinc-200"
          >
            Add Patch
          </Button>
        </div>

        {isSelfPatch && (
          <div className="text-red-500 text-xs font-medium">
            Source and destination cannot be the same module.
          </div>
        )}

        {/* Active Connections List */}
        <div className="space-y-2">
          <h3 className="text-sm font-medium text-zinc-300">Active connections</h3>
          {connections.length === 0 ? (
            <div className="text-zinc-600 text-sm italic py-4 text-center border border-dashed border-zinc-800 rounded">
              No active patches. Connect modules or 'Load' a patch.
            </div>
          ) : (
            <div className="grid gap-2">
              {connections.map((conn) => (
                <div
                  key={conn.id}
                  className="flex items-center justify-between gap-2 p-3 rounded bg-zinc-950 border border-zinc-700/50 group transition-colors"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs wrap-anywhere">
                    <span className="text-zinc-300 font-mono">
                      {sourceLabel(conn.sourceModuleId, conn.sourceNodeName)}
                    </span>
                    <span className="text-zinc-500">→</span>
                    <span className="text-zinc-300 font-mono">
                      {destinationName(conn.destModuleId, conn.destInputName)}
                    </span>
                    <span className="text-zinc-400 text-xs">
                      (
                      {conn.destInputName === SEQUENCE_PITCH_INPUT
                        ? "Sequence Pitch"
                        : conn.destInputName === "gate"
                          ? "Gate"
                          : destinationPortLabel(conn.destModuleId, conn.destInputName)}
                      )
                    </span>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove cable from ${sourceLabel(conn.sourceModuleId, conn.sourceNodeName)} to ${destinationName(conn.destModuleId, conn.destInputName)} ${destinationPortLabel(conn.destModuleId, conn.destInputName)}`}
                    onClick={() => disconnect(conn.id)}
                    className="h-6 w-6 text-zinc-500 hover:text-red-400 hover:bg-zinc-700/50 focus-visible:ring-zinc-500"
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <AlertDialog open={isAlertOpen} onOpenChange={(open) => !open && cancelConnection()}>
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain bg-zinc-900 border-zinc-800 text-zinc-100"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = addButton.current?.disabled ? sourceTrigger.current : addButton.current;
            const scroller = body.current;
            if (!target || !scroller) return;

            // Confirmation moves focus above Add Patch. Reveal the focused
            // control (and its ring) without scrolling any outer container.
            const clip = scroller.getBoundingClientRect();
            const bounds = target.getBoundingClientRect();
            const focusMargin = 4;
            if (bounds.top < clip.top + focusMargin) {
              scroller.scrollTop += bounds.top - clip.top - focusMargin;
            } else if (bounds.bottom > clip.bottom - focusMargin) {
              scroller.scrollTop += bounds.bottom - clip.bottom + focusMargin;
            }
            target.focus({ preventScroll: true });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="text-zinc-100">{alertContent.title}</AlertDialogTitle>
            <AlertDialogDescription className="text-zinc-400">
              {alertContent.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={cancelConnection}
              className="bg-zinc-800 text-zinc-300 hover:bg-zinc-700 border-zinc-700"
            >
              {alertContent.blocking ? "OK" : "Cancel"}
            </AlertDialogCancel>
            {!alertContent.blocking && (
              <AlertDialogAction
                onClick={confirmConnection}
                className="bg-zinc-100 text-zinc-900 hover:bg-zinc-200"
              >
                Add Patch
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DrawerContent>
  );
}
