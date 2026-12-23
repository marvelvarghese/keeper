/**
 * The Members list as data: who is shown, in what order, under what name.
 *
 * The members API returns each member's display name and email
 * (`PublicMember`). A member is shown by their name, with the email beside
 * it; by the email alone when they have set no name; and by the id the API
 * gave only when it could name neither (a service principal, or a moment the
 * API could not look names up). Dependency-free.
 */

import { workspaceRoleOf, type RoleAssignmentLike } from "./roles";

export interface MemberLike {
  id: string;
  subjectType: string;
  subjectId: string;
  status: string;
  joinedAt: string;
  roles: ReadonlyArray<RoleAssignmentLike>;
  displayName?: string | null;
  email?: string | null;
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
  /** True when `name` is an id rather than a person's name or email. */
  nameIsId: boolean;
  /** What the person's circle is drawn from; null when nobody is named. */
  displayName: string | null;
  email: string | null;
  isSelf: boolean;
  role: string | null;
}

function clean(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Who made an API key or a SCIM token (KT-7). Null until the members are known.
 * `left`: they may still have a copy that works. A SCIM token goes on when they
 * leave; a key ends, but not one of somebody who left before that was so.
 */
export function madeBy(createdBy: string | undefined, members: ReadonlyArray<MemberLike> | null | undefined): { text: string; left: boolean } | null {
  if (!createdBy || !members) return null;
  if (createdBy.startsWith("sp_")) return { text: "Made with an API key", left: false };
  const maker = members.find((m) => m.subjectId === createdBy && m.status === "active");
  if (!maker) return { text: "Made by someone who has left", left: true };
  return { text: `Made by ${clean(maker.displayName) ?? clean(maker.email) ?? "a member"}`, left: false };
}

/** Rows for the list: the signed-in person first, then by when they joined. */
export function memberRows(members: ReadonlyArray<MemberLike>, me: MeLike | null): MemberRow[] {
  const rows = members
    .filter((m) => m.status === "active")
    .map((m) => {
      const isSelf = me !== null && m.subjectType === "user" && m.subjectId === me.id;
      // The person's own profile is the freshest word on their own row (they
      // may have just renamed themselves in My account).
      const displayName = isSelf ? clean(me!.displayName) : clean(m.displayName);
      const email = isSelf ? clean(me!.email) : clean(m.email);
      return {
        joinedAt: m.joinedAt,
        row: {
          id: m.id,
          name: displayName ?? email ?? m.subjectId,
          detail: displayName ? email : null,
          nameIsId: displayName === null && email === null,
          displayName,
          email,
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
