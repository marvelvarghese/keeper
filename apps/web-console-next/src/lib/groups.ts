/**
 * Groups in the app (keeper-teams KT-4): what an admin can add to one, and
 * the words for a refusal. The server decides everything. Dependency-free.
 */

import type { PublicGroup } from "@saas/contracts/membership";
import { peopleCount } from "./sharing";
import type { AddablePerson } from "./teamspaces";

/** At most this many groups are offered at once. */
export const GROUPS_SHOWN = 4;

/** The groups not in a teamspace yet whose name holds what is typed, as lines of the same list as people. */
export function addableGroups(typed: string, groups: readonly Pick<PublicGroup, "id" | "name" | "memberCount">[], inside: ReadonlySet<string>): AddablePerson[] {
  const q = typed.trim().toLowerCase();
  if (q === "") return [];
  return groups
    .filter((g) => !inside.has(g.id) && g.name.toLowerCase().includes(q))
    .slice(0, GROUPS_SHOWN)
    .map((g) => ({ subjectId: g.id, name: g.name, detail: `Group, ${peopleCount(g.memberCount)}` }));
}

export function groupErrorMessage(err: unknown, fallback: string): string {
  const e = (err ?? {}) as { status?: number; code?: string; details?: { reason?: string } };
  if (e.details?.reason === "name_taken") return "There is a group with this name already.";
  if (e.details?.reason === "managed_by_scim") return "Your identity provider manages this group. Change it there.";
  if (e.details?.reason === "limit") return "There is no room for more.";
  if (e.status === 404 || e.code === "not_found") return "You can't change that group any more.";
  if (e.status === 429 || e.code === "rate_limited") return "Too many changes at once. Try again in a moment.";
  return fallback;
}
