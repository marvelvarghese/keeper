/**
 * A page's history as the panel shows it (keeper-collab KC-5, design §4):
 * versions grouped by day, newest first, each with its time and who wrote it.
 * Pure TypeScript, so the tests run it without a DOM.
 */

import type { PublicPageVersion } from "@saas/contracts/pages";

export interface VersionLine {
  id: string;
  /** "14:02" in the viewer's time zone. */
  time: string;
  /** The member's name, the agent connection's name, or what is known. */
  who: string;
  agent: boolean;
  /** "Restored", "Enhance", or null. */
  note: string | null;
  createdAt: string;
}

export interface VersionDay {
  /** "Today", "Yesterday", or "Mon 14 Dec" (with the year when it is not this one). */
  label: string;
  lines: VersionLine[];
}

export interface Names {
  /** usr_… → display name or email. */
  people: ReadonlyMap<string, string>;
  /** agc_… → connection name. */
  agents: ReadonlyMap<string, string>;
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function dayLabel(at: Date, now: Date): string {
  if (dayKey(at) === dayKey(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(at) === dayKey(yesterday)) return "Yesterday";
  const options: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" };
  if (at.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return at.toLocaleDateString(undefined, options);
}

export function versionTime(at: Date): string {
  return at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function whoWrote(version: Pick<PublicPageVersion, "actor" | "actorType">, names: Names): { who: string; agent: boolean } {
  if (version.actorType === "agent") return { who: names.agents.get(version.actor) ?? "An agent", agent: true };
  if (version.actorType === "user") return { who: names.people.get(version.actor) ?? "A former member", agent: false };
  return { who: "Keeper", agent: false };
}

function noteFor(version: PublicPageVersion): string | null {
  if (version.reason === "restore") return "Restored";
  // KC-13: a checkpoint the person kept with Cmd-S.
  if (version.reason === "manual") return "Saved";
  if (version.via === "meetings-worker") return "Enhance";
  // KH-4: a change the member applied in the chat.
  if (version.via === "keeper-chat") return "Chat";
  return null;
}

/** Versions (newest first, as the API lists them) grouped by the viewer's day. */
export function groupVersions(versions: readonly PublicPageVersion[], names: Names, now: Date = new Date()): VersionDay[] {
  const days: VersionDay[] = [];
  for (const version of versions) {
    const at = new Date(version.createdAt);
    const label = dayLabel(at, now);
    const { who, agent } = whoWrote(version, names);
    const line: VersionLine = { id: version.id, time: versionTime(at), who, agent, note: noteFor(version), createdAt: version.createdAt };
    const last = days.at(-1);
    if (last && last.label === label) last.lines.push(line);
    else days.push({ label, lines: [line] });
  }
  return days;
}
