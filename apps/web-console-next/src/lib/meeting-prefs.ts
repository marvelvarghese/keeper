/**
 * KG-25: whether a calendar event's meeting records on its own, and which
 * template its notes follow. Recording still needs the meeting's page open:
 * this only decides what Take notes asks for. Dependency-free.
 */

export interface PrefsLike {
  autoRecord: "off" | "accepted";
  defaultTemplateId: string | null;
}

export interface EventPrefsLike {
  autoRecord: boolean | null;
  templateId: string | null;
}

export interface AttendeeLike {
  self?: boolean;
  response?: string;
}

/** People other than the member who accepted the event. */
export function acceptedOthers(attendees: ReadonlyArray<AttendeeLike>): number {
  return attendees.filter((a) => !a.self && a.response === "accepted").length;
}

/** Record this event's meeting? The event's own choice wins; else the member's rule. */
export function shouldRecord(
  event: { attendees: ReadonlyArray<AttendeeLike> },
  prefs: PrefsLike | null | undefined,
  eventPrefs: EventPrefsLike | null | undefined,
): boolean {
  if (eventPrefs && eventPrefs.autoRecord !== null) return eventPrefs.autoRecord;
  return prefs?.autoRecord === "accepted" && acceptedOthers(event.attendees) >= 1;
}

/** The template a meeting from this event follows: the event's, else the member's default, else null (General). */
export function templateFor(prefs: PrefsLike | null | undefined, eventPrefs: EventPrefsLike | null | undefined): string | null {
  return eventPrefs?.templateId ?? prefs?.defaultTemplateId ?? null;
}

export const AUTO_RECORD_OPTIONS: ReadonlyArray<{ value: "off" | "accepted"; label: string }> = [
  { value: "off", label: "Only when I press Record" },
  { value: "accepted", label: "Meetings someone else accepted" },
];
