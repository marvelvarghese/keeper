/**
 * Teamspaces in the app (keeper-teams KT-3): the words for access and roles,
 * which teamspaces are sections of the sidebar, which are in the directory,
 * and where a page can move. The server decides everything; this file is why
 * the app does not offer what would be refused. Dependency-free.
 */

import type { PublicPage, PublicTeamspace, TeamspaceAccessMode, TeamspaceJoinRole } from "@saas/contracts/pages";
import type { TeamspaceRole } from "@saas/contracts/membership";

export const ACCESS_OPTIONS: ReadonlyArray<{ value: TeamspaceAccessMode; label: string; hint: string }> = [
  { value: "open", label: "Open", hint: "Everyone in the workspace can read it and join." },
  { value: "closed", label: "Closed", hint: "Everyone sees its name. Only its members see its pages." },
  { value: "private", label: "Private", hint: "Only its members know it exists. Owners and admins see its name in Settings." },
];

export function accessLabel(access: string): string {
  return ACCESS_OPTIONS.find((o) => o.value === access)?.label ?? access;
}

export function accessHint(access: string): string {
  return ACCESS_OPTIONS.find((o) => o.value === access)?.hint ?? "";
}

export const TEAMSPACE_ROLE_OPTIONS: ReadonlyArray<{ value: TeamspaceRole; label: string }> = [
  { value: "project_admin", label: "Owner" },
  { value: "project_builder", label: "Can edit" },
  { value: "project_viewer", label: "Can view" },
];

export const JOIN_ROLE_OPTIONS: ReadonlyArray<{ value: TeamspaceJoinRole; label: string }> = [
  { value: "project_builder", label: "Can edit" },
  { value: "project_viewer", label: "Can view" },
];

export function teamspaceRoleLabel(role: string): string {
  return TEAMSPACE_ROLE_OPTIONS.find((o) => o.value === role)?.label ?? role;
}

/** Sidebar order: the position as plain strings, as the server sorts, then the id. */
function byPosition(a: PublicTeamspace, b: PublicTeamspace): number {
  return a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The sidebar's sections: the teamspaces the member is in, archived ones left out. */
export function sidebarTeamspaces(all: readonly PublicTeamspace[] | undefined): PublicTeamspace[] {
  return (all ?? []).filter((t) => t.joined && t.archivedAt === null).sort(byPosition);
}

/** The directory: everything the member may know of, by name. */
export function directoryTeamspaces(all: readonly PublicTeamspace[] | undefined): PublicTeamspace[] {
  return (all ?? []).filter((t) => t.archivedAt === null).sort((a, b) => a.name.localeCompare(b.name) || byPosition(a, b));
}

/** What the directory offers for one: Join, the word for being in it, or who to ask. */
export function directoryAction(t: Pick<PublicTeamspace, "joined" | "access">, canJoin: boolean): "joined" | "join" | "ask" {
  if (t.joined) return "joined";
  return t.access === "open" && canJoin ? "join" : "ask";
}

/** Owners, admins and members make and join teamspaces; a viewer is added by an owner (`teamspace.create`, `teamspace.join`). */
export function canMakeTeamspaces(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "builder";
}

export interface MoveTarget {
  /** null: the workspace's own section. */
  teamspaceId: string | null;
  label: string;
  icon: string | null;
}

/** The name of the section that is no teamspace. */
export const WORKSPACE_SECTION = "Workspace";

/**
 * Where "Move to" can put a page: the top of each section the member can write
 * in, but the one it is at the top of already. Empty when there is nowhere
 * else, and the menu then does not offer it.
 */
export function moveTargets(page: Pick<PublicPage, "parentId" | "teamspaceId" | "kind">, all: readonly PublicTeamspace[] | undefined): MoveTarget[] {
  if (page.kind === "row") return [];
  const here = page.teamspaceId ?? null;
  const writable = sidebarTeamspaces(all).filter((t) => t.level === "edit" || t.level === "full");
  if (writable.length === 0 && here === null) return [];
  const targets: MoveTarget[] = [
    ...writable.map((t) => ({ teamspaceId: t.id, label: t.name, icon: t.icon })),
    { teamspaceId: null, label: WORKSPACE_SECTION, icon: null },
  ];
  return targets.filter((t) => page.parentId !== null || t.teamspaceId !== here);
}

/** Can the member add a page at the top of the teamspace? */
export function canAddPages(t: Pick<PublicTeamspace, "level" | "archivedAt">): boolean {
  return t.archivedAt === null && (t.level === "edit" || t.level === "full");
}

/** One line for a refused change to a teamspace or its people. */
export function teamspaceErrorMessage(err: unknown, fallback: string): string {
  const e = (err ?? {}) as { status?: number; code?: string; details?: { reason?: string } };
  if (e.details?.reason === "last_owner") return "A teamspace keeps an owner. Make someone else an owner first.";
  if (e.status === 404 || e.code === "not_found") return "You can't change that teamspace any more.";
  if (e.status === 429 || e.code === "rate_limited") return "Too many changes at once. Try again in a moment.";
  return fallback;
}
