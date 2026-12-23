"use client";

import * as React from "react";
import type { ValueChoice as Choice } from "@saas/contracts/knowledge";

/** KE-7: two values for one thing, and which of them stays. Neither is chosen to begin with. */
export function ValueChoice({ name, options, value, onChange, disabled }: { name: string; options: ReadonlyArray<{ choice: Choice; text: string; from: string }>; value: Choice | undefined; onChange: (choice: Choice) => void; disabled?: boolean }) {
  const group = React.useId();
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="sr-only">{name}: which to keep</legend>
      {options.map((o) => (
        <label key={o.choice} className="flex cursor-pointer items-start gap-2.5 rounded-sm px-1 py-1 hover:bg-hover touch:min-h-11 touch:py-2.5">
          <input type="radio" name={group} checked={value === o.choice} onChange={() => onChange(o.choice)} className="mt-[3px] h-4 w-4 shrink-0 accent-foreground" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {o.text} <span className="text-muted-foreground">{o.from}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
