import { useId, type ReactNode } from "react";
import {
  GATE_PERCENTAGES,
  STEP_COUNT,
  STEP_RATES,
  type StepRate,
} from "../../audio/sequencerPattern";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

const rateLabels: Record<StepRate, string> = {
  whole: "1/1",
  half: "1/2",
  quarter: "1/4",
  eighth: "1/8",
  sixteenth: "1/16",
};

const trackParameterOptions = {
  Steps: Array.from({ length: STEP_COUNT }, (_, index) => ({
    value: String(index + 1),
    text: index + 1,
  })),
  Rate: STEP_RATES.map((rate) => ({ value: rate, text: rateLabels[rate] })),
  Gate: GATE_PERCENTAGES.map((gate) => ({ value: String(gate), text: `${gate}%` })),
};

export function ParameterGroup({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-wrap items-center justify-end gap-x-3.5 gap-y-2"
    >
      {children}
    </div>
  );
}

export function TrackParameter({
  label,
  value,
  onChange,
}: {
  label: keyof typeof trackParameterOptions;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2 text-xs text-zinc-100">
      <label className="text-zinc-400/75" htmlFor={id}>
        {label}
      </label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          id={id}
          size="sm"
          className="w-[82px] border-zinc-800 bg-zinc-950 pr-2.5 text-zinc-100 data-[size=sm]:h-[34px]"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="sequencer-select-options border-zinc-800 bg-zinc-950 text-zinc-100">
          {trackParameterOptions[label].map(({ value, text }) => (
            <SelectItem value={value} key={value}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
