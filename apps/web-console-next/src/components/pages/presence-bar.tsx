"use client";

import * as React from "react";
import { Bot } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { initials, type Present } from "@/lib/room-sync";

/** At most this many people show; the rest are "+n". */
export const PRESENCE_MAX = 5;

/**
 * Who else has the page open (KC-3, design §3): up to five 24px circles with
 * initials in each person's colour, then "+n"; an agent with a small bot
 * glyph under its connection's name. The viewer is not shown.
 */
export function PresenceBar({ people }: { people: Present[] }) {
  if (people.length === 0) return null;
  const shown = people.slice(0, PRESENCE_MAX);
  const more = people.length - shown.length;
  const names = people.map((p) => p.name).join(", ");
  return (
    <div role="group" aria-label={`Also here: ${names}`} className="mr-1 flex items-center">
      {shown.map((person, i) => (
        <Tooltip key={person.key} label={person.agent ? `${person.name} (agent)` : person.name}>
          <span
            className="relative inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold leading-none text-white ring-2 ring-background"
            style={{ backgroundColor: person.colour, marginLeft: i === 0 ? 0 : -6, zIndex: shown.length - i }}
            aria-hidden
          >
            {person.agent ? <Bot className="h-3.5 w-3.5" aria-hidden /> : initials(person.name)}
          </span>
        </Tooltip>
      ))}
      {more > 0 ? (
        <Tooltip label={people.slice(PRESENCE_MAX).map((p) => p.name).join(", ")}>
          <span className="ml-1 text-xs text-muted-foreground" aria-hidden>
            +{more}
          </span>
        </Tooltip>
      ) : null}
    </div>
  );
}
