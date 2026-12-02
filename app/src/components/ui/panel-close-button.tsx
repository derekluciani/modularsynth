import type { ComponentProps } from "react";
import { X } from "lucide-react";
import { Button } from "./button";

type PanelCloseButtonProps = ComponentProps<"button"> & { "aria-label": string };

export function PanelCloseButton(props: PanelCloseButtonProps) {
  return (
    <Button
      type="button"
      size="icon-sm"
      className="bg-zinc-900 text-zinc-400 hover:bg-zinc-800 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-zinc-300"
      {...props}
    >
      <X aria-hidden="true" />
    </Button>
  );
}
