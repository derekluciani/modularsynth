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

// Lucide door-closed and door-open geometry, kept exact at rest.
const CLOSED_DOOR = "M6 20V6A2 2 0 0 1 8 4H16A2 2 0 0 1 18 6V20 M2 20H22 M10 12h.01";
const OPEN_DOOR =
  "M11 4.562v16.157a1 1 0 0 0 1.242.97L19 20V5.562a2 2 0 0 0-1.515-1.94l-4-1A2 2 0 0 0 11 4.561z M11 4H8a2 2 0 0 0-2 2v14 M11 20H2 M22 20H19 M14 12h.01";

function doorPath(progress: number) {
  if (progress === 0) return CLOSED_DOOR;
  if (progress === 1) return OPEN_DOOR;
  const mix = (closed: number, open: number) => closed + (open - closed) * progress;
  const hinge = mix(6, 11);
  const edge = mix(18, 19);
  const panel =
    `M${hinge} ${mix(6, 4.562)}V${mix(20, 20.719)}` +
    `A1 1 0 0 0 ${mix(6, 12.242)} ${mix(20, 21.689)}L${edge} 20V${mix(6, 5.562)}` +
    `A2 2 0 0 0 ${mix(16, 17.485)} ${mix(4, 3.622)}L${mix(8, 13.485)} ${mix(4, 2.622)}` +
    `A2 2 0 0 0 ${hinge} ${mix(6, 4.561)}Z`;
  return `${panel} M11 4H8a2 2 0 0 0-2 2v14 M${hinge} 20H2 M22 20H${edge} M${mix(10, 14)} 12h.01`;
}

function GateDoor({ held }: { held: boolean }) {
  const pathRef = useRef<SVGPathElement>(null);
  const position = useRef(0);
  useLayoutEffect(() => {
    const path = pathRef.current;
    if (!path) return;
    const target = held ? 1 : 0;
    const start = position.current;
    if (start === target) return;
    const motion = window.matchMedia("(prefers-reduced-motion: no-preference)");
    const draw = (value: number) => {
      position.current = value;
      path.setAttribute("d", doorPath(value));
    };
    if (!motion.matches) {
      draw(target);
      return;
    }

    // Write native SVG geometry (CSS `d` doesn't interpolate in WebKit).
    // A reversal starts at the last drawn position, not the previous target.
    const duration = 200 * Math.abs(target - start);
    const startTime = performance.now();
    let frame = requestAnimationFrame(animate);
    function animate(now: number) {
      const progress = Math.max(0, now - startTime) / duration;
      if (progress >= 1 || !motion.matches) draw(target);
      else {
        draw(start + (target - start) * progress);
        frame = requestAnimationFrame(animate);
      }
    }
    function finish() {
      cancelAnimationFrame(frame);
      draw(target);
    }
    motion.addEventListener("change", finish);
    return () => {
      cancelAnimationFrame(frame);
      motion.removeEventListener("change", finish);
    };
  }, [held]);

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
      <path ref={pathRef} data-panel="" d={CLOSED_DOOR} />
    </svg>
  );
}

function isHintVisible(hint: HTMLDivElement) {
  if (document.hidden) return false;
  const { left, right, top, bottom, width, height } = hint.getBoundingClientRect();
  if (width === 0 || height === 0) return false;

  // An exiting drawer still paints above the rack but is inert to hit testing.
  const exitingDrawer = document.querySelector('[data-slot="drawer-content"][inert]');
  const drawerBox = exitingDrawer?.getBoundingClientRect();
  if (
    drawerBox &&
    left < drawerBox.right &&
    right > drawerBox.left &&
    top < drawerBox.bottom &&
    bottom > drawerBox.top
  ) {
    return false;
  }

  // The tooltip can be in the layout but behind a drawer or clipped by the viewport.
  // Test inside its rounded corners as well as at the center so the text is readable.
  const inset = 6;
  const points: [number, number][] = [
    [left + inset, top + inset],
    [right - inset, top + inset],
    [left + inset, bottom - inset],
    [right - inset, bottom - inset],
    [left + width / 2, top + height / 2],
  ];
  return points.every(([x, y]) => document.elementFromPoint(x, y) === hint);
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
  const hintRef = useRef<HTMLDivElement>(null);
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
    const hint = hintRef.current;
    if (!hintOpen || !hint) return;
    // Let the browser scroll a newly focused button into view before checking the hint.
    const frame = requestAnimationFrame(() => {
      if (isHintVisible(hint)) markHintSeen();
      else hideHint();
    });
    return () => cancelAnimationFrame(frame);
  }, [hideHint, hintOpen]);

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
      {/* Size the hint against the CardHeader container, not the icon-sized action. */}
      <div
        ref={hintRef}
        id={hintId}
        hidden={!hintOpen}
        role="tooltip"
        className="absolute right-0 bottom-full z-20 w-[100cqi] rounded-md border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 shadow-xl"
      >
        To audition the envelope, connect Envelope → Envelope Out to Amp Envelope In, then hold this
        button.
      </div>
      <Button
        type="button"
        variant="outline"
        size="icon-lg"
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
