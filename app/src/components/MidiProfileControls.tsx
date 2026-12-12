import { useId, useRef, useState } from "react";
import { useMidiLearn } from "../midi/MidiSessionContext";
import { DEFAULT_PROFILE_ID } from "../midi/mapping-storage";
import type { ProfileSelection } from "../midi/midi-learn";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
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
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

const focusStyle =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-300";
const buttonStyle = `bg-zinc-900 border-zinc-700 text-zinc-100 hover:bg-zinc-800 hover:text-zinc-100 ${focusStyle}`;
const dialogStyle =
  "max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain border-zinc-700 bg-zinc-950 text-zinc-100";

const nameActions = {
  create: { title: "Create MIDI profile", submit: "Create profile", success: "Profile created." },
  duplicate: {
    title: "Duplicate MIDI profile",
    submit: "Duplicate profile",
    success: "Profile duplicated.",
  },
  rename: { title: "Rename MIDI profile", submit: "Rename profile", success: "Profile renamed." },
};
type NameAction = keyof typeof nameActions;
type ProfileDialog = { kind: NameAction | "delete"; scope: symbol; originalName: string };

export function MidiProfileControls({
  panelOpen,
  profile,
  restoreFocus,
  storageWarningId,
}: {
  panelOpen: boolean;
  profile: ProfileSelection | null;
  restoreFocus: (...preferred: (Element | null)[]) => void;
  storageWarningId: string | undefined;
}) {
  const model = useMidiLearn();
  const selectId = useId();
  const nameId = useId();
  const errorId = useId();
  const feedbackId = useId();
  const chooser = useRef<HTMLSelectElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const editedScope = useRef<symbol | null>(null);
  const [dialog, setDialog] = useState<ProfileDialog | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState<{ scope: symbol; message: string } | null>(null);
  const dialogCurrent = panelOpen && dialog !== null && dialog.scope === profile?.scope;
  const nameAction = dialog && dialog.kind !== "delete" ? nameActions[dialog.kind] : null;
  const message = feedback && feedback.scope === profile?.scope ? feedback.message : null;

  const openDialog = (kind: ProfileDialog["kind"], button: HTMLButtonElement) => {
    if (!profile || profile.scope !== model.getSnapshot().profile?.scope) return;
    // Don't let a CC open a Learn conflict over a profile dialog.
    model.cancel();
    opener.current = button;
    setName(kind === "rename" ? profile.active.name : "");
    setError("");
    setFeedback(null);
    setDialog({ kind, scope: profile.scope, originalName: profile.active.name });
  };
  const closeDialog = (open: boolean) => {
    if (!open) setDialog(null);
  };
  const restoreDialogFocus = (event: Event) => {
    event.preventDefault();
    const original = opener.current;
    opener.current = null;
    const scope = editedScope.current;
    editedScope.current = null;
    // After a successful edit, read the updated value and feedback from the focused chooser.
    // Cancel and hotplug still return to the opener or the existing fallback.
    const edited = scope !== null && scope === model.getSnapshot().profile?.scope;
    restoreFocus(edited ? chooser.current : original, chooser.current);
  };
  const showNameError = (message: string) => {
    setError(message);
    nameInput.current?.focus();
  };
  const submitEdit = (action: ProfileDialog) => {
    const { kind, scope, originalName } = action;
    const result = model.editProfile(scope, kind === "delete" ? { kind } : { kind, name });
    if (result.kind === "invalid-name") {
      showNameError(result.message);
      return;
    }
    if (result.kind === "saved") {
      const updated = model.getSnapshot().profile;
      if (updated) {
        const activeName = updated.active.name;
        const summary =
          kind === "delete"
            ? `Deleted profile “${originalName}”.`
            : kind === "rename" && activeName === originalName
              ? "Profile name unchanged."
              : nameActions[kind].success;
        editedScope.current = updated.scope;
        setFeedback({
          scope: updated.scope,
          message: `${summary} Active profile: “${activeName}”.`,
        });
      }
    }
    setDialog(null);
  };

  return (
    <>
      {profile && (
        <div className="grid max-w-md gap-2">
          <Label htmlFor={selectId}>Mapping profile</Label>
          <select
            ref={chooser}
            id={selectId}
            name="mappingProfile"
            value={profile.active.id}
            aria-describedby={
              message ? [feedbackId, storageWarningId].filter(Boolean).join(" ") : undefined
            }
            onChange={(event) => model.selectProfile(profile.scope, event.currentTarget.value)}
            className={`h-9 w-full min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-zinc-100 ${focusStyle}`}
          >
            {profile.options.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <div className="flex flex-wrap gap-2">
            {(
              [
                { kind: "create", label: "New profile" },
                { kind: "duplicate", label: "Duplicate profile" },
                { kind: "rename", label: "Rename profile" },
                { kind: "delete", label: "Delete profile" },
              ] satisfies { kind: ProfileDialog["kind"]; label: string }[]
            ).map(({ kind, label }) => (
              <Button
                key={kind}
                type="button"
                variant="outline"
                size="sm"
                className={buttonStyle}
                aria-haspopup="dialog"
                disabled={
                  (kind === "rename" || kind === "delete") &&
                  profile.active.id === DEFAULT_PROFILE_ID
                }
                onClick={(event) => openDialog(kind, event.currentTarget)}
              >
                {label}
              </Button>
            ))}
          </div>
          {message && (
            <p id={feedbackId} className="wrap-anywhere text-zinc-300">
              {message}
            </p>
          )}
        </div>
      )}
      <Dialog open={Boolean(dialogCurrent && nameAction)} onOpenChange={closeDialog}>
        <DialogContent
          className={dialogStyle}
          showCloseButton={false}
          onCloseAutoFocus={restoreDialogFocus}
        >
          <DialogHeader>
            <DialogTitle>{nameAction?.title}</DialogTitle>
            <DialogDescription className="wrap-anywhere text-zinc-300">
              {dialog?.kind === "create"
                ? "Start with no assignments."
                : dialog?.kind === "duplicate"
                  ? `Copy assignments from “${dialog.originalName}”.`
                  : dialog?.kind === "rename"
                    ? `Change the name of “${dialog.originalName}” without changing its assignments.`
                    : ""}
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!dialogCurrent || !dialog || dialog.kind === "delete") return;
              submitEdit(dialog);
            }}
          >
            <Label htmlFor={nameId}>Profile name (required)</Label>
            <Input
              ref={nameInput}
              id={nameId}
              type="text"
              name="profileName"
              required
              value={name}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              className={`border-zinc-700 bg-zinc-950 text-zinc-100 ${focusStyle}`}
              onInvalid={(event) => {
                event.preventDefault();
                showNameError("Enter a profile name.");
              }}
              onChange={(event) => {
                setName(event.currentTarget.value);
                setError("");
              }}
            />
            <p id={errorId} aria-live="polite" className="text-sm text-red-300">
              {error}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <DialogClose asChild>
                <Button type="button" variant="outline" className={buttonStyle}>
                  Cancel
                </Button>
              </DialogClose>
              <Button
                type="submit"
                className={`bg-zinc-100 text-zinc-950 hover:bg-zinc-200 ${focusStyle}`}
              >
                {nameAction?.submit}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog open={dialogCurrent && dialog?.kind === "delete"} onOpenChange={closeDialog}>
        <AlertDialogContent className={dialogStyle} onCloseAutoFocus={restoreDialogFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete MIDI profile?</AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere text-zinc-300">
              Delete “{dialog?.originalName}” and its assignments? This can’t be undone. Default
              will become active.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className={buttonStyle}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={`bg-red-800 text-white hover:bg-red-700 ${focusStyle}`}
              onClick={() => {
                if (dialogCurrent && dialog?.kind === "delete") submitEdit(dialog);
              }}
            >
              Delete profile
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
