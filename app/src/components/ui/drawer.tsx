import {
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ComponentProps,
  type RefObject,
} from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { cn } from "@/lib/utils";

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";
const prefersReducedMotion = () => window.matchMedia(reducedMotionQuery).matches;
function subscribeToReducedMotion(notify: () => void) {
  const preference = window.matchMedia(reducedMotionQuery);
  preference.addEventListener("change", notify);
  return () => preference.removeEventListener("change", notify);
}

// Adapt the shadcn Drawer to Radix directly: Vaul 1.1.2 leaves its underlying
// Radix Dialog modal even when the Drawer is configured as nonmodal.
function Drawer(props: Omit<ComponentProps<typeof DialogPrimitive.Root>, "modal">) {
  return <DialogPrimitive.Root {...props} modal={false} />;
}

function DrawerTrigger(props: ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerClose(props: ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="drawer-close" {...props} />;
}

function DrawerTitle(props: ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="drawer-title" {...props} />;
}

type DrawerContentProps = Pick<
  ComponentProps<typeof DialogPrimitive.Content>,
  "children" | "className" | "style"
> & {
  open: boolean;
  loopFocus: boolean;
  initialFocusRef: RefObject<HTMLElement | null>;
  returnFocusRef: RefObject<HTMLElement | null>;
};

function DrawerContent({
  className,
  open,
  loopFocus,
  initialFocusRef,
  returnFocusRef,
  ...props
}: DrawerContentProps) {
  const isActive = useRef(false);
  const wasOpen = useRef(false);
  const reducedMotion = useSyncExternalStore(subscribeToReducedMotion, prefersReducedMotion);

  useLayoutEffect(() => {
    // Presence can keep the drawer mounted through a close and reopen. Move
    // focus with the open state, not when the exit animation finishes.
    if (open !== wasOpen.current) {
      const target = open ? initialFocusRef : returnFocusRef;
      target.current?.focus({ preventScroll: true });
    } else if (
      open &&
      loopFocus &&
      (!isActive.current || document.activeElement === document.body)
    ) {
      // Resizing can make a previously focused synth control inert.
      initialFocusRef.current?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [initialFocusRef, loopFocus, open, returnFocusRef]);

  // The media query can cancel the exit animation before Presence unmounts it.
  if (!open && reducedMotion) return null;

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Content
        data-slot="drawer-content"
        className={cn(
          "fixed top-0 right-0 z-40 flex h-dvh flex-col border-l motion-safe:duration-200",
          // Presence needs different animation names. Reverse the entry's default ease curve.
          "motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:slide-in-from-right-full",
          "motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:slide-out-to-right-full motion-safe:data-[state=closed]:ease-[cubic-bezier(0.75,0,0.75,0.9)]",
          className,
        )}
        aria-describedby={undefined}
        aria-modal={(open && loopFocus) || undefined}
        inert={!open}
        {...props}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          initialFocusRef.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onFocusCapture={() => (isActive.current = true)}
        onPointerDownCapture={() => (isActive.current = true)}
        onInteractOutside={(event) => {
          event.preventDefault();
          if (!open) return;
          if (!loopFocus) {
            isActive.current = false;
            return;
          }

          // A narrow gutter has no usable controls. Don't let a gutter click
          // blur the drawer, and recover focus if it was already lost.
          const { originalEvent } = event.detail;
          if (originalEvent.type !== "pointerdown") return;
          originalEvent.preventDefault();
          if (document.activeElement === document.body) {
            initialFocusRef.current?.focus({ preventScroll: true });
          }
        }}
        onEscapeKeyDown={(event) => {
          // Radix sends Escape to the top layer. When the synth is usable,
          // Escape on an uncovered control should not dismiss the drawer.
          if (!open || (!loopFocus && !isActive.current)) event.preventDefault();
        }}
        onKeyDownCapture={(event) => {
          // Radix Dialog loops Tab even in nonmodal mode. Keep native Tab
          // navigation unless the app is inert; leave portaled menus alone.
          if (
            !loopFocus &&
            event.key === "Tab" &&
            event.target instanceof Node &&
            event.currentTarget.contains(event.target)
          ) {
            event.stopPropagation();
          }
        }}
      />
    </DialogPrimitive.Portal>
  );
}

export { Drawer, DrawerClose, DrawerContent, DrawerTitle, DrawerTrigger };
