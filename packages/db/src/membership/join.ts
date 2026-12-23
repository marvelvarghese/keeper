// keeper-teams KT-6 (design §5.2, §5.3): a person joins a workspace without an
// invitation, because of their email's domain or their identity provider.

import { isUniqueViolation } from "../d1/errors.js";
import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { RecordGroupChange } from "./groups.js";
import type { MembershipResult } from "./types.js";

export type MemberStanding = "none" | "active" | "removed";

export interface Standing {
  standing: MemberStanding;
  /** Their row, when there is one: somebody who comes back keeps it. */
  memberId: string | null;
  /** An invitation to this email that can still be accepted; the newest. */
  invitation: { id: string; role: string } | null;
}

/** Where a person stands with a workspace. `email` is one they have shown to be theirs. */
export async function memberStanding(executor: SqlExecutor, orgId: Uuid, subjectId: string, email: string | null, now: Date): Promise<MembershipResult<Standing>> {
  try {
    const [members, invitations] = await executeBatch(executor, [
      { text: `SELECT id, status FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2`, params: [orgId, subjectId] },
      {
        text: `SELECT id, role FROM membership_organization_invitations
                WHERE org_id = $1 AND email_lower = $2 AND status = 'pending' AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at > $3
                ORDER BY created_at DESC, id LIMIT 1`,
        params: [orgId, email?.toLowerCase() ?? "", now.toISOString()],
      },
    ]);
    const member = members?.rows[0];
    const invitation = invitations?.rows[0];
    return {
      ok: true,
      value: {
        standing: !member ? "none" : member.status === "active" ? "active" : "removed",
        memberId: member ? String(member.id) : null,
        invitation: invitation ? { id: String(invitation.id), role: String(invitation.role) } : null,
      },
    };
  } catch {
    return { ok: false, error: { kind: "internal", message: "Failed to read the member" } };
  }
}

/** Which of these people are active members. */
export async function activeMembers(executor: SqlExecutor, orgId: Uuid, subjectIds: readonly string[]): Promise<MembershipResult<string[]>> {
  try {
    const { rows } = await executor.execute<Record<string, unknown>>(
      `SELECT subject_id FROM membership_organization_members
        WHERE org_id = $1 AND subject_type = 'user' AND status = 'active' AND subject_id IN (SELECT value FROM json_each($2))`,
      [orgId, JSON.stringify(subjectIds)],
    );
    return { ok: true, value: rows.map((r) => String(r.subject_id)) };
  } catch {
    return { ok: false, error: { kind: "internal", message: "Failed to read the members" } };
  }
}

/**
 * Makes somebody a member, with their role and `record` in the same batch.
 * `was` is what `memberStanding` said: with an invitation it is used up, and
 * brings back somebody who was removed; without one only a person who never
 * was a member joins, unless `restore` (KT-7: the directory has them). False when nothing was written, because they are one
 * now or the invitation is gone.
 */
export async function joinOrganization(
  executor: SqlExecutor,
  input: { orgId: Uuid; subjectId: string; was: Standing; memberId: string; roleAssignmentId: string; role: string; restore?: boolean; at: Date; record: RecordGroupChange },
): Promise<MembershipResult<boolean>> {
  const at = input.at.toISOString();
  const { orgId, subjectId, memberId, was } = input;
  const invitation = was.invitation?.id;
  const active = (org: string, subject: string) => `EXISTS (SELECT 1 FROM membership_organization_members WHERE org_id = ${org} AND subject_id = ${subject} AND status = 'active')`;
  const joinedNow = (n: number) => ({ where: `EXISTS (SELECT 1 FROM membership_organization_members WHERE id = $${n} AND status = 'active' AND updated_at = $${n + 1})`, params: [memberId, at] });
  const now = joinedNow(6);
  try {
    const results = await executeBatch(executor, [
      ...(invitation
        ? [
            {
              text: `UPDATE membership_organization_invitations SET status = 'accepted', accepted_at = $2
                      WHERE id = $1 AND org_id = $3 AND status = 'pending' AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at > $2 AND NOT ${active("$3", "$4")}`,
              params: [invitation, at, orgId, subjectId],
            },
          ]
        : []),
      // A removal from before KT-7 may have left some of theirs, and they would count again.
      ...(was.memberId ? [{ text: `UPDATE membership_role_assignments SET revoked_at = $3 WHERE org_id = $1 AND subject_id = $2 AND revoked_at IS NULL AND NOT ${active("$1", "$2")}`, params: [orgId, subjectId, at] }] : []),
      {
        text: `INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type, created_at, updated_at)
               SELECT $1, $2, $3, 'user', $4, $4
                WHERE ${
                  invitation
                    ? `NOT ${active("$2", "$3")} AND EXISTS (SELECT 1 FROM membership_organization_invitations WHERE id = $5 AND status = 'accepted' AND accepted_at = $4)`
                    : input.restore
                      ? `NOT ${active("$2", "$3")}`
                      : `NOT EXISTS (SELECT 1 FROM membership_organization_members WHERE org_id = $2 AND subject_id = $3)`
                }
               ON CONFLICT (org_id, subject_id) DO UPDATE SET status = 'active', updated_at = excluded.updated_at
               RETURNING id`,
        params: [memberId, orgId, subjectId, at, ...(invitation ? [invitation] : [])],
      },
      {
        text: `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref, created_at)
               SELECT $1, $2, $3, 'user', $4, 'organization', NULL, $5
                WHERE ${now.where}`,
        params: [input.roleAssignmentId, orgId, subjectId, input.role, at, ...now.params],
      },
      ...input.record(joinedNow),
    ]);
    return { ok: true, value: (results[(invitation ? 1 : 0) + (was.memberId ? 1 : 0)]?.rows.length ?? 0) > 0 };
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: true, value: false };
    return { ok: false, error: { kind: "internal", message: "Failed to join the organization" } };
  }
}
