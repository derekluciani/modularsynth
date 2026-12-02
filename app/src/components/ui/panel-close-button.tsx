import type { ComponentProps } from "react";
import { X } from "lucide-react";
import { Button } from "./button";

type PanelCloseButtonProps = ComponentProps<"button"> & { "aria-label": string };

export function PanelCloseButton(props: PanelCloseButtonProps) {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon-sm"
      className="border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-300"
      {...props}
    >
      <X aria-hidden="true" />
    </Button>
  );
}
