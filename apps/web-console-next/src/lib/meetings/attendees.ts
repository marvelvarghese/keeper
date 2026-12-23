/**
 * KX-4: who a meeting's notes can be shared with: the people of its invite,
 * which its maker alone sees. Everyone starts unticked.
 */

import { isEmailAddress } from "@saas/contracts/follow-ups";
import type { MeetingCalendarEvent } from "@saas/contracts/calendar";
import type { GetPageAccessResponse, PublicPage } from "@saas/contracts/pages";
import type { ShareMember } from "../sharing";

export interface AttendeeRow {
  /** Their address, lower case. */
  email: string;
  name: string | null;
  principal: { userId: string } | { email: string };
  /** The page is open to them already: sharing it again could only take from them. */
  has: boolean;
}

type Access = Pick<GetPageAccessResponse, "entries" | "restricted">;

export function attendeeRows(
  event: Pick<MeetingCalendarEvent, "attendees" | "ownAddress">,
  selfEmail: string | null | undefined,
  members: readonly ShareMember[],
  access: Access,
  page: Pick<PublicPage, "teamspaceId">,
): AttendeeRow[] {
  const own = new Set([selfEmail, event.ownAddress].map((a) => a?.trim().toLowerCase()));
  const rows = new Map<string, AttendeeRow>();
  const everyone = access.entries.some((e) => "workspace" in e.principal) || (access.restricted === null && !page.teamspaceId);
  for (const attendee of event.attendees) {
    const email = attendee.email?.trim().toLowerCase();
    if (!isEmailAddress(email) || own.has(email) || rows.has(email)) continue;
    const member = members.find((m) => m.email?.toLowerCase() === email);
    const has = access.entries.some((e) => ("email" in e.principal && e.principal.email === email) || (member !== undefined && "userId" in e.principal && e.principal.userId === member.userId));
    rows.set(email, {
      email,
      name: member?.name ?? (attendee.name?.replace(/\s+/g, " ").trim() || null),
      principal: member ? { userId: member.userId } : { email },
      has: has || (member !== undefined && everyone),
    });
  }
  return [...rows.values()];
}

export function isGuestRow(row: AttendeeRow): boolean {
  return "email" in row.principal;
}

export function shareLabel(ticked: number): string {
  return ticked === 0 ? "Save" : ticked === 1 ? "Share with 1 person" : `Share with ${ticked} people`;
}

export function sharedToast(people: number): string {
  return people === 0 ? "Saved" : people === 1 ? "Shared with 1 person" : `Shared with ${people} people`;
}

/** It holds for the page, not for the people ticked now: said as it is. */
export function guestTranscriptLine(workspaceName: string): string {
  return `Anyone outside ${workspaceName} who has this page, now or later, can read the transcript`;
}

/** The same, where it was ticked but the workspace has it off for now: turned on again, it is open again. */
export function guestTranscriptPaused(): string {
  return "Guests can't read the transcript while this workspace has that turned off. They can again if it's turned back on.";
}
