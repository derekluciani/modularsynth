import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { Button } from "../ui/button";
import "./HoldGate.css";

const HINT_KEY = "synth_adsr_hold_gate_hint_seen";
let hintSeen = false;
function hasSeenHint() {
  try {
    return hintSeen || sessionStorage.getItem(HINT_KEY) === "true";
  } catch {
    return hintSeen;
  }
}
function markHintSeen() {
  hintSeen = true;
  try {
    sessionStorage.setItem(HINT_KEY, "true");
  } catch {
    // Storage can be blocked. Keep the allowance spent on this page.
  }
}

// Lucide's closed/open paths, normalized to matching SVG commands so the
// browser can interpolate the panel, knob, and threshold and reverse a swing.
function GateDoor({ held }: { held: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-slot="gate-door"
    >
      <path d="M11 4H8a2 2 0 0 0-2 2v14" />
      <path d={held ? "M11 20H2" : "M18 20H2"} />
      <path d={held ? "M22 20H19" : "M22 20H18"} />
      <path
        data-panel=""
        d={
          held
            ? "M11 4.562V20.719A1 1 0 0 0 12.242 21.689L19 20V5.562A2 2 0 0 0 17.485 3.622L13.485 2.622A2 2 0 0 0 11 4.562Z"
            : "M6 6V20A1 1 0 0 0 6 20L18 20V6A2 2 0 0 0 16 4L8 4A2 2 0 0 0 6 6Z"
        }
      />
      <path d={held ? "M14 12h.01" : "M10 12h.01"} />
    </svg>
  );
}

type GateKey = " " | "Enter";
const isGateKey = (key: string): key is GateKey => key === " " || key === "Enter";
type HoldInput = { kind: "pointer"; id: number } | { kind: "key"; key: GateKey };
export type HoldGateHandle = { cancel: () => void };

export function HoldGate({
  onGateChange,
  disabled,
  ref,
}: {
  onGateChange: (open: boolean) => void;
  disabled: boolean;
  ref: Ref<HoldGateHandle>;
}) {
  const [held, setHeld] = useState(false);
  const input = useRef<HoldInput | null>(null);
  const pointerOver = useRef(false);
  const focusVisible = useRef(false);
  const hintId = useId();
  const [hintAvailable, setHintAvailable] = useState(() => !hasSeenHint());
  const [hintOpen, setHintOpen] = useState(false);

  function showHint() {
    if (!hasSeenHint()) setHintOpen(true);
  }
  const hideHint = useCallback(() => {
    if (hasSeenHint()) setHintAvailable(false);
    setHintOpen(false);
  }, []);
  useLayoutEffect(() => {
    // Spend the allowance only once React has actually made the tooltip visible.
    if (hintOpen) markHintSeen();
  }, [hintOpen]);

  function press(source: HoldInput) {
    if (input.current) return;
    input.current = source;
    onGateChange(true);
    setHeld(true);
  }
  const cancel = useCallback(() => {
    if (!input.current) return;
    input.current = null;
    onGateChange(false);
    setHeld(false);
  }, [onGateChange]);
  useImperativeHandle(ref, () => ({ cancel }), [cancel]);

  useEffect(() => {
    const onBlur = () => {
      cancel();
      hideHint();
    };
    const onVisibilityChange = () => {
      if (document.hidden) onBlur();
    };
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (input.current) onGateChange(false);
    };
  }, [cancel, hideHint, onGateChange]);

  useEffect(() => {
    if (!hintOpen) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      hideHint();
      cancel();
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [cancel, hideHint, hintOpen]);

  // Once dismissed, keep the accessible name but no longer describe the button with the hint.
  function dismissIfUninterested() {
    if (!pointerOver.current && !focusVisible.current) hideHint();
  }
  function endPointer(id: number) {
    if (input.current?.kind === "pointer" && input.current.id === id) cancel();
  }

  return (
    <div
      className="relative"
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") pointerOver.current = true;
      }}
      onPointerLeave={() => {
        pointerOver.current = false;
        dismissIfUninterested();
      }}
    >
      <div
        id={hintId}
        hidden={!hintOpen}
        role="tooltip"
        className="absolute bottom-full left-0 z-20 w-full rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 shadow-xl"
      >
        To audition the envelope, connect ADSR’s Envelope Out to Amp’s Envelope In, then hold this
        button.
      </div>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label="Hold Gate"
        aria-describedby={hintAvailable ? hintId : undefined}
        data-held={held}
        disabled={disabled}
        onPointerEnter={(event) => {
          if (event.pointerType === "touch") return;
          showHint();
        }}
        onFocus={(event) => {
          focusVisible.current = event.currentTarget.matches(":focus-visible");
          if (focusVisible.current) showHint();
        }}
        onBlur={() => {
          focusVisible.current = false;
          dismissIfUninterested();
          cancel();
        }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || input.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          press({ kind: "pointer", id: event.pointerId });
        }}
        onPointerUp={(event) => endPointer(event.pointerId)}
        onPointerCancel={(event) => endPointer(event.pointerId)}
        onLostPointerCapture={(event) => endPointer(event.pointerId)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && input.current) {
            event.preventDefault();
            cancel();
          }
          if (!isGateKey(event.key)) return;
          event.preventDefault();
          if (!event.repeat) press({ kind: "key", key: event.key });
        }}
        onKeyUp={(event) => {
          if (!isGateKey(event.key)) return;
          event.preventDefault();
          if (input.current?.kind === "key" && input.current.key === event.key) cancel();
        }}
        className="touch-none focus-visible:ring-zinc-400"
      >
        <GateDoor held={held} />
      </Button>
    </div>
  );
}
