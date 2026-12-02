import { useRef, type ComponentProps } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { cn } from "@/lib/utils";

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
  "children" | "className" | "onOpenAutoFocus" | "onCloseAutoFocus"
> & { loopFocus: boolean };

function DrawerContent({ className, loopFocus, ...props }: DrawerContentProps) {
  const isActive = useRef(false);
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Content
        data-slot="drawer-content"
        className={cn(
          "fixed top-0 right-0 z-40 flex h-dvh flex-col border-l motion-safe:animate-in motion-safe:slide-in-from-right-full motion-safe:duration-200",
          className,
        )}
        aria-describedby={undefined}
        aria-modal={loopFocus || undefined}
        {...props}
        onFocusCapture={() => (isActive.current = true)}
        onPointerDownCapture={() => (isActive.current = true)}
        onInteractOutside={(event) => {
          isActive.current = false;
          event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          // Radix dispatches Escape to the top layer, but the user may have
          // moved on to an uncovered part of the synth.
          if (!isActive.current) event.preventDefault();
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
