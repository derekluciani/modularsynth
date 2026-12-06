import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from "react";
import { Usb } from "lucide-react";
import { useMidiLearn } from "../midi/MidiLearnContext";
import { createInputPreference } from "../midi/mapping-storage";
import { MidiInputs } from "../midi/midi-inputs";
import { targetName, type Target, type TargetId } from "../midi/parameter";
import type { CcSource } from "../midi/cc";
import { MidiProfileControls } from "./MidiProfileControls";
import { Button } from "./ui/button";
import { PanelCloseButton } from "./ui/panel-close-button";
import { Label } from "./ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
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

const focusStyle =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-300";
const buttonStyle = `bg-zinc-900 border-zinc-700 text-zinc-100 hover:bg-zinc-800 hover:text-zinc-100 ${focusStyle}`;
const selectStyle = `w-full min-w-0 bg-zinc-950 border-zinc-700 text-zinc-100 data-[placeholder]:text-zinc-400 ${focusStyle}`;
const menuStyle =
  "bg-zinc-950 border-zinc-700 text-zinc-100 max-w-(--radix-select-content-available-width)";

const describeSource = ({ channel, cc }: CcSource) => `Channel ${channel}, CC ${cc}`;
const savedInputUnavailable =
  "Saved MIDI input is unavailable. It will reconnect when it’s available.";

function isVisibleFocusTarget(element: Element | null): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element !== document.body &&
    element.isConnected &&
    !element.matches(":disabled") &&
    !element.closest("[hidden], [inert]") &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === "visible"
  );
}

function describeInput(state: ReturnType<MidiInputs["getSnapshot"]>) {
  switch (state.kind) {
    case "inactive":
      return "";
    case "requesting":
      return "";
    case "unavailable":
      return "Web MIDI is unavailable. Use a browser that supports Web MIDI on a secure page.";
    case "blocked":
      return "MIDI access was blocked. Check your browser’s site permissions, then select MIDI again.";
    case "ready":
      switch (state.selection.kind) {
        case "waiting":
          return "";
        case "disconnected":
          return `${state.selection.input.name} disconnected. Assignments are kept. Select an input to continue.${state.inputs.length ? "" : " No MIDI inputs are connected."}`;
        case "opening":
          return `Opening ${state.selection.input.name}…`;
        case "failed":
          return `Could not open ${state.selection.input.name}. Select an input to try again.`;
        case "selected": {
          const selected = state.selection.input;
          return `Listening to ${state.inputs.find(({ id }) => id === selected.id)?.name ?? selected.name}.`;
        }
        case "none":
          return state.inputs.length
            ? "Select a MIDI input to start."
            : "No MIDI inputs are connected. Connect a controller to continue.";
        default: {
          const exhaustive: never = state.selection;
          return exhaustive;
        }
      }
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

export function MidiControls({
  actionsRef,
  children,
  trailingAction,
}: {
  actionsRef: Ref<HTMLDivElement>;
  children: ReactNode;
  trailingAction: ReactNode;
}) {
  const model = useMidiLearn();
  const panelId = useId();
  const inputId = useId();
  const targetId = useId();
  const statusId = useId();
  const storageStatusId = useId();
  const headerButton = useRef<HTMLButtonElement>(null);
  const inputTrigger = useRef<HTMLButtonElement>(null);
  const learnButton = useRef<HTMLButtonElement>(null);
  const targetTrigger = useRef<HTMLButtonElement>(null);
  const selectedInputControls = useRef<HTMLDivElement>(null);
  const focusBeforeLearnFinish = useRef<Element | null>(null);
  const focusBeforeConflict = useRef<Element | null>(null);
  const [open, setOpen] = useState(false);
  const [inputs] = useState(
    () =>
      new MidiInputs(
        { select: model.selectInput, receive: model.receive },
        createInputPreference(() => window.localStorage),
      ),
  );
  const inputState = useSyncExternalStore(inputs.subscribe, inputs.getSnapshot);
  const subscribeToLearn = useCallback(
    (notify: () => void) => {
      let previousKind = model.getSnapshot().learn.kind;
      return model.subscribe(() => {
        const { kind } = model.getSnapshot().learn;
        // Save focus before React removes the target Select or Radix focuses the modal.
        if (previousKind === "choose-target" || previousKind === "capture") {
          const focused = document.activeElement;
          if (kind === "conflict") focusBeforeConflict.current = focused;
          if (kind === "learned" || kind === "canceled") {
            focusBeforeLearnFinish.current = focused === document.body ? null : focused;
          }
        }
        previousKind = kind;
        notify();
      });
    },
    [model],
  );
  const { profile, targets, assignments, learn, persisted } = useSyncExternalStore(
    subscribeToLearn,
    model.getSnapshot,
  );
  const choosingParameter = learn.kind === "choose-target" || learn.kind === "capture";
  const restoreLearnFocus = useCallback((...preferred: (Element | null)[]) => {
    for (const candidate of [
      ...preferred,
      learnButton.current,
      inputTrigger.current,
      headerButton.current,
    ]) {
      if (!isVisibleFocusTarget(candidate)) continue;
      if (document.activeElement !== candidate) candidate.focus();
      if (document.activeElement === candidate) return;
    }
  }, []);
  useLayoutEffect(() => {
    const original = focusBeforeLearnFinish.current;
    focusBeforeLearnFinish.current = null;
    if (original && !isVisibleFocusTarget(document.activeElement)) restoreLearnFocus(original);
  }, [learn.kind, restoreLearnFocus]);
  useEffect(() => {
    const unsubscribeInputs = inputs.subscribe(() => {
      const state = inputs.getSnapshot();
      if (state.kind !== "ready") return;
      const focused = document.activeElement;
      const removed =
        (state.selection.kind === "disconnected" || state.selection.kind === "waiting") &&
        selectedInputControls.current?.contains(focused);
      if (!state.inputs.length && (removed || focused === inputTrigger.current))
        headerButton.current?.focus();
      else if (removed) inputTrigger.current?.focus();
    });
    return () => {
      unsubscribeInputs();
      inputs.dispose();
    };
  }, [inputs]);
  useLayoutEffect(() => {
    if (learn.kind === "choose-target") targetTrigger.current?.focus();
  }, [learn.kind]);

  const ready = inputState.kind === "ready";
  const selected =
    ready && inputState.selection.kind === "selected" ? inputState.selection.input : null;
  const opening =
    ready && inputState.selection.kind === "opening" ? inputState.selection.input : null;
  const picking = choosingParameter || learn.kind === "conflict";
  const targetGroups = new Map<string, [Target, ...Target[]]>();
  for (const target of targets) {
    const group = targetGroups.get(target.moduleId);
    if (group) group.push(target);
    else targetGroups.set(target.moduleId, [target]);
  }
  const describeTarget = (id: TargetId) => {
    const target = targets.find((entry) => entry.id === id);
    return target ? targetName(target) : `Unavailable target (${id})`;
  };
  const describeAssignment = (assignment: (typeof assignments)[number]) =>
    `${describeSource(assignment)} to ${describeTarget(assignment.target)}`;
  const learnStatus = (() => {
    switch (learn.kind) {
      case "idle":
      case "conflict":
        return ""; // The modal announces its own title and description.
      case "choose-target":
        return "Step 1 of 2: Choose a synth target.";
      case "capture": {
        const action = targets.some(
          (target) => target.id === learn.target && target.kind === "action",
        );
        const instruction = action
          ? "Press the desired MIDI CC button"
          : "Move a MIDI knob or fader";
        return `Step 2 of 2: ${instruction} for ${describeTarget(learn.target)}.`;
      }
      case "learned":
        return `Assigned ${describeAssignment(learn.assignment)}.`;
      case "removed":
        return `Removed assignment for ${describeTarget(learn.assignment.target)}.`;
      case "canceled":
        return "MIDI Learn canceled. Assignments unchanged.";
      default: {
        const exhaustive: never = learn;
        return exhaustive;
      }
    }
  })();
  const savedId = ready ? inputState.preference.id : null;
  const preferenceStatus =
    ready && savedId !== null && !inputState.inputs.some(({ id }) => id === savedId)
      ? savedInputUnavailable
      : "";
  const inputStatus = [describeInput(inputState), preferenceStatus].filter(Boolean).join(" ");
  const storageStatus = [
    !persisted &&
      "Browser storage is unavailable for MIDI profiles. Changes will last for this session only.",
    ready &&
      !inputState.preference.persisted &&
      "Browser storage is unavailable for the MIDI input selection. It won’t be remembered after reload.",
  ]
    .filter(Boolean)
    .join(" ");

  const closePanel = () => {
    model.cancel();
    setOpen(false);
    headerButton.current?.focus();
  };

  return (
    <>
      <div ref={actionsRef} className="flex flex-wrap items-center gap-2">
        {children}
        <Button
          ref={headerButton}
          type="button"
          variant="outline"
          size="sm"
          className={`${buttonStyle} hidden border-zinc-800 md:inline-flex`}
          aria-expanded={open}
          aria-controls={panelId}
          aria-disabled={inputState.kind === "requesting" || undefined}
          onClick={() => {
            if (inputState.kind === "requesting") return;
            if (ready && open) {
              closePanel();
              return;
            }
            setOpen(true);
            if (!ready) void inputs.enable();
          }}
        >
          <Usb aria-hidden="true" />
          MIDI
        </Button>
        {trailingAction}
      </div>
      <p role="status" className="sr-only">
        {inputStatus} {open && learnStatus} {open && storageStatus}
      </p>
      <section
        id={panelId}
        hidden={!open}
        className="w-full min-w-0 space-y-4 rounded-lg border border-zinc-800 bg-zinc-950 p-4 text-sm text-zinc-100 shadow-lg"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">MIDI Learn</h2>
          <PanelCloseButton aria-label="Close MIDI Learn" onClick={closePanel} />
        </div>
        <p id={statusId} className="wrap-anywhere text-zinc-300">
          {inputState.kind === "requesting" ? "Waiting for MIDI permission…" : inputStatus}
        </p>
        {storageStatus && (
          <p id={storageStatusId} className="text-zinc-300">
            {storageStatus}
          </p>
        )}
        {ready && (
          <div className="grid max-w-md gap-2">
            <Label htmlFor={inputId}>MIDI input</Label>
            <Select
              value={selected?.id ?? opening?.id ?? ""}
              onValueChange={(id) => void inputs.select(id)}
              disabled={!inputState.inputs.length}
            >
              <SelectTrigger
                ref={inputTrigger}
                id={inputId}
                aria-describedby={statusId}
                className={selectStyle}
              >
                <SelectValue placeholder="Select an input" />
              </SelectTrigger>
              <SelectContent className={menuStyle} align="start">
                {inputState.inputs.map((input) => (
                  <SelectItem key={input.id} value={input.id} className="wrap-anywhere">
                    {input.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div
          ref={selectedInputControls}
          className={selected ? "space-y-4" : undefined}
          hidden={!selected}
        >
          <MidiProfileControls
            panelOpen={open}
            profile={selected ? profile : null}
            restoreFocus={restoreLearnFocus}
            storageWarningId={!persisted ? storageStatusId : undefined}
          />
          {selected && (
            <>
              <div className="space-y-2">
                <Button
                  ref={learnButton}
                  type="button"
                  variant="outline"
                  size="sm"
                  className={buttonStyle}
                  aria-disabled={picking || undefined}
                  onClick={() => {
                    if (!picking) model.start();
                  }}
                >
                  Learn<span className="sr-only"> MIDI assignment</span>
                </Button>
                <p className="text-zinc-300">
                  {learnStatus ||
                    "Choose a target, then move a MIDI knob or fader for a parameter or press a CC button for transport."}
                </p>
                {/* Unmount the Select, including its portal, when the workflow leaves target selection. */}
                {choosingParameter && (
                  <div className="max-w-md space-y-2">
                    <Label htmlFor={targetId}>Synth target</Label>
                    <Select
                      value={learn.kind === "capture" ? learn.target : ""}
                      onValueChange={model.choose}
                    >
                      <SelectTrigger id={targetId} ref={targetTrigger} className={selectStyle}>
                        <SelectValue placeholder="Select a target" />
                      </SelectTrigger>
                      <SelectContent
                        className={menuStyle}
                        align="start"
                        onCloseAutoFocus={(event) => {
                          const { kind } = model.getSnapshot().learn;
                          if (kind === "choose-target" || kind === "capture") return;
                          event.preventDefault();
                          if (kind !== "conflict" && document.activeElement === document.body) {
                            restoreLearnFocus();
                          }
                        }}
                      >
                        {[...targetGroups].map(([moduleId, group]) => (
                          <SelectGroup key={moduleId}>
                            <SelectLabel className="text-zinc-400">
                              {group[0].moduleName}
                            </SelectLabel>
                            {group.map((target) => (
                              <SelectItem key={target.id} value={target.id}>
                                {targetName(target)}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={buttonStyle}
                      onClick={model.cancel}
                    >
                      Cancel<span className="sr-only"> MIDI Learn</span>
                    </Button>
                  </div>
                )}
              </div>
              <div className="space-y-2">
                <h3 className="font-semibold">Assignments</h3>
                {assignments.length === 0 ? (
                  <p className="text-zinc-400">No assignments for this profile yet.</p>
                ) : (
                  <>
                    <p className="text-zinc-400">
                      For mapped sliders, move the hardware control to meet or pass the on-screen
                      position before it takes over.
                    </p>
                    <ul className="divide-y divide-zinc-800">
                      {assignments.map((assignment) => (
                        <li
                          key={assignment.target}
                          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2"
                        >
                          <div className="min-w-0 wrap-anywhere">
                            <p>{describeTarget(assignment.target)}</p>
                            <p className="text-xs text-zinc-400">{describeSource(assignment)}</p>
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className={buttonStyle}
                            onClick={() => {
                              learnButton.current?.focus();
                              model.remove(assignment.target);
                            }}
                          >
                            Remove
                            <span className="sr-only">
                              {" "}
                              assignment for {describeTarget(assignment.target)}
                            </span>
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </section>
      <AlertDialog
        open={learn.kind === "conflict"}
        onOpenChange={(next) => {
          if (!next) model.cancel();
        }}
      >
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain border-zinc-700 bg-zinc-950 text-zinc-100"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const original = focusBeforeConflict.current;
            focusBeforeConflict.current = null;
            restoreLearnFocus(original);
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Replace MIDI assignments?</AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere text-zinc-300">
              {learn.kind === "conflict" &&
                `Assign ${describeAssignment(learn.next)}. This replaces: ${learn.replaced.map(describeAssignment).join("; ")}.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className={buttonStyle}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={`bg-zinc-100 text-zinc-950 hover:bg-zinc-200 ${focusStyle}`}
              onClick={model.confirm}
            >
              Replace
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
