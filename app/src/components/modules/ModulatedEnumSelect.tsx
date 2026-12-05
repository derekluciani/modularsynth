import { useId, useSyncExternalStore } from "react";
import type { EnumControl, EnumOption } from "../../audio/enumModulation";
import { Label } from "../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

export function ModulatedEnumSelect<Value extends string>({
  control,
  moduleName,
  label,
  options,
}: {
  control: EnumControl<Value>;
  moduleName: string;
  label: "Shape" | "Type";
  options: readonly EnumOption<Value>[];
}) {
  const id = useId();
  const { value, modulated } = useSyncExternalStore(control.subscribe, control.getSnapshot);
  const optionLabel = options.find((option) => option.value === value)?.label ?? value;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-zinc-400">
        <Label htmlFor={id} className="text-xs">
          {label}
        </Label>
        <span id={`${id}-status`} className={modulated ? undefined : "invisible"}>
          Modulated
        </span>
      </div>
      <Select
        value={value}
        onValueChange={modulated ? undefined : control.setManual}
        disabled={modulated}
      >
        <SelectTrigger
          id={id}
          aria-label={`${moduleName} ${label}`}
          aria-describedby={modulated ? `${id}-status` : undefined}
          className="h-8 w-28 max-w-full text-xs bg-zinc-950 border-zinc-800 text-zinc-100"
        >
          <SelectValue>{optionLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent className="bg-zinc-950 border-zinc-800 text-zinc-100">
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
