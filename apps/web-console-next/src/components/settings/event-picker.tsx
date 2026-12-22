"use client";

import * as React from "react";
import { ChevronRight } from "lucide-react";
import { KEEPER_EVENT_AREAS } from "@saas/contracts/keeper-events";
import { cn } from "@/lib/cn";
import { AREAS, areaState, eventsOf, isSelected, toggleArea, toggleEvent } from "@/lib/webhooks";

/** The events an endpoint gets (KU-3): a tick for a whole area, or its types one by one. */
export function EventPicker({ value, onChange }: { value: ReadonlySet<string>; onChange: (next: Set<string>) => void }) {
  const [open, setOpen] = React.useState<ReadonlySet<string>>(new Set());
  const toggleOpen = (area: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(area)) next.add(area);
      return next;
    });

  return (
    <fieldset>
      <legend className="pb-1.5 text-xs font-medium text-muted-foreground">Events</legend>
      <ul className="max-h-64 divide-y divide-border/70 overflow-y-auto rounded-md border border-border">
        {AREAS.map((area) => {
          const state = areaState(value, area);
          const label = KEEPER_EVENT_AREAS[area];
          const expanded = open.has(area);
          return (
            <li key={area}>
              <div className="flex items-center gap-2 px-2 py-1.5 text-sm">
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-label={`${label}: show each event`}
                  onClick={() => toggleOpen(area)}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover touch:h-10 touch:w-10"
                >
                  <ChevronRight className={cn("h-4 w-4 transition-transform", expanded && "rotate-90")} aria-hidden />
                </button>
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={state === "all"}
                    ref={(el) => {
                      if (el) el.indeterminate = state === "some";
                    }}
                    onChange={() => onChange(toggleArea(value, area))}
                  />
                  <span>{label}</span>
                </label>
              </div>
              {expanded ? (
                <ul className="pb-1.5 pl-10 pr-2">
                  {eventsOf(area).map((e) => (
                    <li key={e.type}>
                      <label className="flex cursor-pointer items-start gap-2 py-1 text-sm">
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={isSelected(value, e.type)}
                          onChange={() => onChange(toggleEvent(value, area, e.type))}
                        />
                        <span className="min-w-0">
                          {e.when}
                          <code className="block break-all font-mono text-xs text-faint">{e.type}</code>
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
