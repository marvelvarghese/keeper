/**
 * The Members list as data: who is shown, in what order, under what name.
 *
 * The members API returns a subject id per member and no name or email
 * (`PublicMember`). The signed-in person's own row is filled in from their
 * profile; everyone else is shown by the id the API gave, never a made-up
 * name. Dependency-free.
 */

import { workspaceRoleOf, type RoleAssignmentLike } from "./roles";

export interface MemberLike {
  id: string;
  subjectType: string;
  subjectId: string;
  status: string;
  joinedAt: string;
  roles: ReadonlyArray<RoleAssignmentLike>;
}

export interface MeLike {
  id: string;
  email: string;
  displayName: string | null;
}

export interface MemberRow {
  id: string;
  /** The line the row shows. */
  name: string;
  /** A second, quieter value on the same line (the person's email), if known. */
  detail: string | null;
  /** True when `name` is an id rather than a person's name. */
  nameIsId: boolean;
  isSelf: boolean;
  role: string | null;
}

/** Rows for the list: the signed-in person first, then by when they joined. */
export function memberRows(members: ReadonlyArray<MemberLike>, me: MeLike | null): MemberRow[] {
  const rows = members
    .filter((m) => m.status === "active")
    .map((m) => {
      const isSelf = me !== null && m.subjectType === "user" && m.subjectId === me.id;
      const display = isSelf ? me!.displayName?.trim() || null : null;
      return {
        joinedAt: m.joinedAt,
        row: {
          id: m.id,
          name: isSelf ? (display ?? me!.email) : m.subjectId,
          detail: isSelf && display ? me!.email : null,
          nameIsId: !isSelf,
          isSelf,
          role: workspaceRoleOf(m.roles),
        } satisfies MemberRow,
      };
    });
  rows.sort((a, b) => {
    if (a.row.isSelf !== b.row.isSelf) return a.row.isSelf ? -1 : 1;
    return a.joinedAt.localeCompare(b.joinedAt);
  });
  return rows.map((r) => r.row);
}

/** How many owners the listed members include. */
export function ownerCount(rows: ReadonlyArray<MemberRow>): number {
  return rows.filter((r) => r.role === "owner").length;
}

export interface InvitationLike {
  id: string;
  email: string;
  role: string;
  status: string;
  createdAt: string;
}

/** Invitations still waiting for an answer, newest first. */
export function pendingInvitations<T extends InvitationLike>(invitations: ReadonlyArray<T>): T[] {
  return invitations
    .filter((i) => i.status === "pending")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Good enough to stop a typo before the request; the API is the judge. */
export function isEmail(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim());
}
