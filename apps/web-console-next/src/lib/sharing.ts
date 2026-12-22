/**
 * KS-8: the Share dialog's access list as data (keeper-sharing design §4).
 *
 * `GET …/pages/{id}/access` answers the caller's level, `canShare`, the
 * nearest restriction and every grant on the page and above it. This turns
 * that into the dialog's rows:
 *
 *   Everyone at <workspace>   its role, "No access" when the page is restricted
 *                             and the workspace holds no grant, or "By role"
 *                             when it inherits (each member at their own role)
 *   each person or email      their role; an inherited one says "from <page>"
 *
 * and says which menu each row gets: a row of the page's own (change the role,
 * Remove), an inherited one (where to change it instead), or none (read-only,
 * for a caller without `canShare`).
 *
 * The workspace row's choices, kept simple:
 *   - not restricted:     "By role" (as now) or "No access", which restricts.
 *   - restricted here:    a role grants the workspace that role on the page;
 *                         "No access" removes the workspace's grant; "By role"
 *                         lifts the restriction, so the page inherits again
 *                         (which is what "the workspace's level again" means:
 *                         each member at their workspace role).
 *   - restricted above:   inherited: the menu names the restricted page.
 *
 * Dependency-free, so the DOM-less suite tests it (tests/web-console-next).
 */

import { GUESTS_OFF, TURNED_OFF_CODE } from "./workspace-settings";

export type AccessRole = "view" | "comment" | "edit" | "full";

export const ACCESS_ROLES: readonly AccessRole[] = ["full", "edit", "comment", "view"];

export const ROLE_LABELS: Record<AccessRole, string> = {
  full: "Full access",
  edit: "Can edit",
  comment: "Can comment",
  view: "Can view",
};

/** What the workspace row can show besides a role. */
export type WorkspaceValue = AccessRole | "none" | "inherit";

export const NO_ACCESS_LABEL = "No access";
export const BY_ROLE_LABEL = "By role";

export function roleLabel(value: WorkspaceValue): string {
  if (value === "none") return NO_ACCESS_LABEL;
  if (value === "inherit") return BY_ROLE_LABEL;
  return ROLE_LABELS[value];
}

export type Principal = { userId: string } | { email: string } | { workspace: true } | { serviceId: string } | { groupId: string };

/** KU-2: an API key the page can be shared with (src/lib/api-keys.ts makes them). */
export interface ShareConnectionLike {
  serviceId: string;
  name: string;
  detail: string;
  works: boolean;
  roles: AccessRole[];
}

export interface AccessEntryLike {
  grantId: string;
  principal: Principal;
  role: AccessRole;
  from: string;
  fromTitle: string;
  inherited: boolean;
}

export interface AccessLike {
  level: string;
  canShare: boolean;
  restricted: { pageId: string; title: string; inherited: boolean } | null;
  entries: ReadonlyArray<AccessEntryLike>;
}

/** A member as the suggestions and names need them. */
export interface ShareMember {
  /** The member's user id, `usr_…` (a grant's `userId`). */
  userId: string;
  name: string;
  email: string | null;
}

/** KT-4: a group the page can be shared with. */
export interface ShareGroup {
  /** `grp_…` */
  groupId: string;
  name: string;
  memberCount: number;
}

export function peopleCount(n: number): string {
  return n === 1 ? "1 person" : `${n} people`;
}

/** The menu a row offers. */
export type RowMenu =
  | { kind: "change"; options: WorkspaceValue[]; remove: boolean }
  | { kind: "inherited"; fromPageId: string; fromTitle: string }
  | { kind: "none" };

export interface AccessRow {
  key: string;
  kind: "workspace" | "member" | "email" | "connection" | "group";
  /** The line the row shows: the workspace, a member's name, or an email. */
  label: string;
  /** A quieter second value: a member's email. */
  detail: string | null;
  value: WorkspaceValue;
  /** "from <page>" for an inherited row; null for the page's own. */
  from: string | null;
  grantId: string | null;
  principal: Principal | null;
  menu: RowMenu;
}

export function untitled(title: string): string {
  return title.trim() || "Untitled";
}

/** The workspace row: see the file comment for its choices. */
export function workspaceRow(access: AccessLike, workspaceName: string, opts: { guest?: boolean } = {}): AccessRow {
  const label = `Everyone at ${workspaceName}`;
  // (review) A guest, even at full, cannot restrict or open the page to the
  // workspace (the API answers 403): their workspace row is read-only.
  if (opts.guest) access = { ...access, canShare: false };
  const grants = access.entries.filter((e) => "workspace" in e.principal);
  const own = grants.find((e) => !e.inherited) ?? null;
  const base = { key: "workspace", kind: "workspace" as const, label, detail: null, principal: { workspace: true } as Principal };
  if (!access.restricted) {
    return {
      ...base,
      value: "inherit",
      from: null,
      grantId: null,
      menu: access.canShare ? { kind: "change", options: ["inherit", "none"], remove: false } : { kind: "none" },
    };
  }
  if (access.restricted.inherited) {
    // Restricted above: what the workspace holds is decided on that page.
    const inherited = grants[0] ?? null;
    return {
      ...base,
      value: own?.role ?? inherited?.role ?? "none",
      from: `from ${untitled(access.restricted.title)}`,
      grantId: own?.grantId ?? null,
      menu: access.canShare
        ? { kind: "inherited", fromPageId: access.restricted.pageId, fromTitle: untitled(access.restricted.title) }
        : { kind: "none" },
    };
  }
  return {
    ...base,
    value: own?.role ?? "none",
    from: null,
    grantId: own?.grantId ?? null,
    menu: access.canShare ? { kind: "change", options: [...ACCESS_ROLES, "none", "inherit"], remove: false } : { kind: "none" },
  };
}

/** One row per person or email grant, the page's own first, each named. */
export function peopleRows(
  access: AccessLike,
  members: ReadonlyArray<ShareMember>,
  opts: { guest?: boolean } = {},
): AccessRow[] {
  const byId = new Map(members.map((m) => [m.userId, m]));
  const rows: AccessRow[] = [];
  for (const e of access.entries) {
    if ("workspace" in e.principal || "serviceId" in e.principal || "groupId" in e.principal) continue;
    const member = "userId" in e.principal ? byId.get(e.principal.userId) ?? null : null;
    const label = "userId" in e.principal ? member?.name ?? (opts.guest ? "A workspace member" : "A former member") : e.principal.email;
    const detail = member && member.email && member.email !== member.name ? member.email : null;
    rows.push({
      key: e.grantId,
      kind: "userId" in e.principal ? "member" : "email",
      label,
      detail,
      value: e.role,
      from: e.inherited ? `from ${untitled(e.fromTitle)}` : null,
      grantId: e.grantId,
      principal: e.principal,
      menu: !access.canShare
        ? { kind: "none" }
        : e.inherited
          ? { kind: "inherited", fromPageId: e.from, fromTitle: untitled(e.fromTitle) }
          : { kind: "change", options: [...ACCESS_ROLES], remove: true },
    });
  }
  // The page's own grants first; the order the API gave within each.
  return [...rows.filter((r) => r.from === null), ...rows.filter((r) => r.from !== null)];
}

/** KT-4: one row per group the page is shared with. A deleted one gives nobody anything and can be removed. */
export function groupRows(access: AccessLike, groups: ReadonlyArray<ShareGroup> | null): AccessRow[] {
  const byId = new Map((groups ?? []).map((g) => [g.groupId, g]));
  const rows: AccessRow[] = [];
  for (const e of access.entries) {
    if (!("groupId" in e.principal)) continue;
    const known = byId.get(e.principal.groupId);
    rows.push({
      key: e.grantId,
      kind: "group",
      // null: not read (a guest, or still loading), so it is not called deleted.
      label: known?.name ?? (groups === null ? "A group" : "A deleted group"),
      detail: known ? peopleCount(known.memberCount) : null,
      value: e.role,
      from: e.inherited ? `from ${untitled(e.fromTitle)}` : null,
      grantId: e.grantId,
      principal: e.principal,
      menu: !access.canShare
        ? { kind: "none" }
        : e.inherited
          ? { kind: "inherited", fromPageId: e.from, fromTitle: untitled(e.fromTitle) }
          : { kind: "change", options: known || groups === null ? [...ACCESS_ROLES] : [], remove: true },
    });
  }
  return [...rows.filter((r) => r.from === null), ...rows.filter((r) => r.from !== null)];
}

/** Up to `limit` groups matching the query by name, those already on the page left out. */
export function suggestGroups(query: string, groups: ReadonlyArray<ShareGroup>, access: AccessLike | null, limit = 4): ShareGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const already = new Set((access?.entries ?? []).flatMap((e) => (!e.inherited && "groupId" in e.principal ? [e.principal.groupId] : [])));
  return groups.filter((g) => !already.has(g.groupId) && g.name.toLowerCase().includes(q)).slice(0, limit);
}

/**
 * KU-2: one row per API key the page is shared with. Only owners and admins
 * can list keys, so for anyone else (and for a revoked key) it has no name.
 */
export function connectionRows(access: AccessLike, connections: ReadonlyArray<ShareConnectionLike>): AccessRow[] {
  const byId = new Map(connections.map((c) => [c.serviceId, c]));
  const rows: AccessRow[] = [];
  for (const e of access.entries) {
    if (!("serviceId" in e.principal)) continue;
    const known = byId.get(e.principal.serviceId);
    rows.push({
      key: e.grantId,
      kind: "connection",
      label: known?.name ?? "A connection",
      detail: known?.detail ?? "API key",
      value: e.role,
      from: e.inherited ? `from ${untitled(e.fromTitle)}` : null,
      grantId: e.grantId,
      principal: e.principal,
      menu: !access.canShare
        ? { kind: "none" }
        : e.inherited
          ? { kind: "inherited", fromPageId: e.from, fromTitle: untitled(e.fromTitle) }
          : { kind: "change", options: known ? [...known.roles] : [], remove: true },
    });
  }
  return [...rows.filter((r) => r.from === null), ...rows.filter((r) => r.from !== null)];
}

/** Up to `limit` keys matching the query by name, those already on the page left out. */
export function suggestConnections<T extends ShareConnectionLike>(
  query: string,
  connections: ReadonlyArray<T>,
  access: AccessLike | null,
  limit = 4,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const already = new Set(
    (access?.entries ?? []).flatMap((e) => (!e.inherited && "serviceId" in e.principal ? [e.principal.serviceId] : [])),
  );
  return connections.filter((c) => c.works && !already.has(c.serviceId) && c.name.toLowerCase().includes(q)).slice(0, limit);
}

/** Every row of the list, the workspace's first. */
export function accessRows(
  access: AccessLike,
  workspaceName: string,
  members: ReadonlyArray<ShareMember>,
  opts: { guest?: boolean; connections?: ReadonlyArray<ShareConnectionLike>; groups?: ReadonlyArray<ShareGroup> | null } = {},
): AccessRow[] {
  return [
    workspaceRow(access, workspaceName, opts),
    ...groupRows(access, opts.groups ?? null),
    ...peopleRows(access, members, opts),
    ...connectionRows(access, opts.connections ?? []),
  ];
}

/** (review) What a grant, a revoke, a restriction or a guest's removal leaves stale: the pages and the guests list. */
export function keysAfterSharingChange(orgId: string): Array<readonly unknown[]> {
  return [["pages", orgId], ["guests", orgId]];
}

/** What choosing `next` on the workspace row does (null: nothing to do). */
export type WorkspaceChange =
  | { kind: "restrict" }
  | { kind: "unrestrict" }
  | { kind: "grant"; role: AccessRole }
  | { kind: "revoke"; grantId: string };

export function workspaceChange(row: AccessRow, restrictedHere: boolean, next: WorkspaceValue): WorkspaceChange | null {
  if (next === row.value) return null;
  if (!restrictedHere) return next === "none" ? { kind: "restrict" } : null;
  if (next === "inherit") return { kind: "unrestrict" };
  if (next === "none") return row.grantId ? { kind: "revoke", grantId: row.grantId } : null;
  return { kind: "grant", role: next };
}

/** True when the restriction sits on this page (not inherited from above). */
export function restrictedHere(access: AccessLike): boolean {
  return access.restricted !== null && !access.restricted.inherited;
}

/** Up to `limit` members matching the query by name or email, those already on the page left out. */
export function suggestMembers(
  query: string,
  members: ReadonlyArray<ShareMember>,
  access: AccessLike | null,
  limit = 6,
): ShareMember[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const already = new Set(
    (access?.entries ?? []).filter((e) => !e.inherited && "userId" in e.principal).map((e) => (e.principal as { userId: string }).userId),
  );
  return members
    .filter((m) => !already.has(m.userId))
    .filter((m) => m.name.toLowerCase().includes(q) || (m.email ?? "").toLowerCase().includes(q))
    .slice(0, limit);
}

/** Good enough to stop a typo before the request; the API is the judge. */
function looksLikeEmail(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim());
}

/**
 * Who "Invite" shares with: the member picked from the suggestions; else a
 * member whose email is the one typed (a member grant follows them, an email
 * grant would make them a guest); else the email; else an error to show.
 */
export function invitee(
  input: string,
  picked: ShareMember | null,
  members: ReadonlyArray<ShareMember>,
): { principal: { userId: string } | { email: string } } | { error: string } {
  if (picked) return { principal: { userId: picked.userId } };
  const raw = input.trim();
  if (!raw) return { error: "Type an email or a name" };
  if (!looksLikeEmail(raw)) return { error: "Pick a member, or type an email address" };
  const email = raw.toLowerCase();
  const member = members.find((m) => (m.email ?? "").toLowerCase() === email);
  return member ? { principal: { userId: member.userId } } : { principal: { email } };
}

/** The line an API refusal shows in the dialog. */
export function shareErrorMessage(status: number, code?: string): string {
  if (code === TURNED_OFF_CODE) return GUESTS_OFF;
  if (status === 409) return "A restricted page keeps someone with full access";
  if (status === 403) return "Only a member can restrict a page";
  if (status === 404) return "You can't change who has access to this page";
  if (status === 422 || code === "validation_failed") return "That isn't someone this page can be shared with";
  return "Couldn't change who has access";
}

/** Settings → Members → Guests: by email, each with how many pages they hold. */
export function guestRows(guests: ReadonlyArray<{ email: string; pages: number }>): Array<{ email: string; pages: string }> {
  return [...guests]
    .sort((a, b) => a.email.localeCompare(b.email))
    .map((g) => ({ email: g.email, pages: g.pages === 1 ? "1 page" : `${g.pages} pages` }));
}
