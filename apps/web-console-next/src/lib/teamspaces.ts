/**
 * Teamspaces in the app (keeper-teams KT-3): the words for access and roles,
 * which teamspaces are sections of the sidebar, which are in the directory,
 * and where a page can move. The server decides everything; this file is why
 * the app does not offer what would be refused. Dependency-free.
 */

import type { PublicPage, PublicTeamspace, TeamspaceAccessMode, TeamspaceJoinRole } from "@saas/contracts/pages";
import type { TeamspaceRole } from "@saas/contracts/membership";
import { TEAMSPACES_OFF, isTurnedOff } from "./workspace-settings";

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
 * in, but the one it is at the top of already. Empty when there is no other;
 * the dialog still has "Under a page…" (KG-33).
 */
export function moveTargets(
  page: Pick<PublicPage, "parentId" | "teamspaceId" | "kind">,
  all: readonly PublicTeamspace[] | undefined,
  /** KG-33: the workspace's own top is Meetings for one, and the way back out of a page. */
  { meeting = false }: { meeting?: boolean } = {},
): MoveTarget[] {
  if (page.kind === "row") return [];
  const here = page.teamspaceId ?? null;
  const writable = sidebarTeamspaces(all).filter((t) => t.level === "edit" || t.level === "full");
  if (writable.length === 0 && here === null && !meeting) return [];
  const targets: MoveTarget[] = [
    ...writable.map((t) => ({ teamspaceId: t.id, label: t.name, icon: t.icon })),
    { teamspaceId: null, label: meeting ? "Meetings" : WORKSPACE_SECTION, icon: null },
  ];
  return targets.filter((t) => page.parentId !== null || t.teamspaceId !== here);
}

/** KG-33: may the member move pages at all: they write in the workspace, or in a teamspace. */
export function canMovePages(role: string | null | undefined, all: readonly PublicTeamspace[] | undefined): boolean {
  return role !== "viewer" || sidebarTeamspaces(all).some((t) => t.level === "edit" || t.level === "full");
}

/** KG-33: of `pages`, those `page` can be put under: each once, not itself, what is inside it, where it is, or a place the member only reads. */
export function pagesToMoveUnder(
  page: Pick<PublicPage, "id" | "parentId">,
  pages: readonly PublicPage[],
  all: readonly PublicTeamspace[] | undefined,
  isInside: (id: string) => boolean,
): PublicPage[] {
  const readOnly = new Set((all ?? []).filter((t) => t.level === "view" || t.level === "none" || t.archivedAt !== null).map((t) => t.id));
  const seen = new Set<string>();
  return pages.filter((p) => {
    if (seen.has(p.id) || p.kind !== "page" || p.trashedAt || p.id === page.id || p.id === page.parentId) return false;
    if ((p.teamspaceId && readOnly.has(p.teamspaceId)) || isInside(p.id)) return false;
    seen.add(p.id);
    return true;
  });
}

/** Can the member add a page at the top of the teamspace? */
export function canAddPages(t: Pick<PublicTeamspace, "level" | "archivedAt">): boolean {
  return t.archivedAt === null && (t.level === "edit" || t.level === "full");
}

/** One line for a refused change to a teamspace or its people. */
export function teamspaceErrorMessage(err: unknown, fallback: string): string {
  const e = (err ?? {}) as { status?: number; code?: string; details?: { reason?: string } };
  if (e.details?.reason === "last_owner") return "A teamspace keeps an owner. Make someone else an owner first.";
  if (e.details?.reason === "through_group") return "Their access comes from a group. Change the group instead.";
  if (isTurnedOff(e)) return TEAMSPACES_OFF;
  if (e.status === 404 || e.code === "not_found") return "You can't change that teamspace any more.";
  if (e.status === 429 || e.code === "rate_limited") return "Too many changes at once. Try again in a moment.";
  return fallback;
}

export interface AddablePerson {
  /** `usr_…` */
  subjectId: string;
  name: string;
  /** Their email, when the name is not it. */
  detail: string | null;
}

interface WorkspacePerson {
  subjectType: string;
  subjectId: string;
  status: string;
  displayName?: string | null;
  email?: string | null;
}

/** At most this many people are offered at once; typing more narrows them. */
export const ADDABLE_SHOWN = 6;

/** Workspace members not in the teamspace yet whose name or email holds what is typed; nobody until something is. */
export function addablePeople(typed: string, members: readonly WorkspacePerson[], inside: ReadonlySet<string>): AddablePerson[] {
  const q = typed.trim().toLowerCase();
  if (q === "") return [];
  const out: AddablePerson[] = [];
  for (const m of members) {
    if (m.subjectType !== "user" || m.status !== "active" || inside.has(m.subjectId)) continue;
    const name = (m.displayName ?? "").trim();
    const email = (m.email ?? "").trim();
    if (!`${name} ${email}`.toLowerCase().includes(q)) continue;
    out.push({ subjectId: m.subjectId, name: name || email, detail: name && email ? email : null });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name)).slice(0, ADDABLE_SHOWN);
}

/** Is the workspace's own section shown? Always while there is no other; else only when it holds pages (or could not be read). */
export function showWorkspaceSection(teamspaces: number, pages: readonly unknown[] | undefined): boolean {
  return teamspaces === 0 || pages === undefined || pages.length > 0;
}

/** Settings → Teamspaces: all of them by name, archived ones last. */
export function settingsTeamspaces(all: readonly PublicTeamspace[] | undefined): PublicTeamspace[] {
  return [...(all ?? [])].sort(
    (a, b) => Number(a.archivedAt !== null) - Number(b.archivedAt !== null) || a.name.localeCompare(b.name) || byPosition(a, b),
  );
}
