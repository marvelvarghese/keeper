// keeper-teams KT-6 (design §5.2, §5.3): a person joins a workspace without an
// invitation, because of their email's domain or their identity provider.

import { isUniqueViolation } from "../d1/errors.js";
import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { RecordGroupChange } from "./groups.js";
import type { MembershipResult } from "./types.js";

export type MemberStanding = "none" | "active" | "removed";

export async function memberStanding(executor: SqlExecutor, orgId: Uuid, subjectId: string): Promise<MembershipResult<MemberStanding>> {
  try {
    const { rows } = await executor.execute<Record<string, unknown>>(
      `SELECT status FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2`,
      [orgId, subjectId],
    );
    return { ok: true, value: !rows[0] ? "none" : rows[0].status === "active" ? "active" : "removed" };
  } catch {
    return { ok: false, error: { kind: "internal", message: "Failed to read the member" } };
  }
}

/** Makes somebody who never was a member one, with their role and `record` in the same batch. False when they are, or were, one. */
export async function joinOrganization(
  executor: SqlExecutor,
  input: { orgId: Uuid; subjectId: string; memberId: string; roleAssignmentId: string; role: string; at: Date; record: RecordGroupChange },
): Promise<MembershipResult<boolean>> {
  const at = input.at.toISOString();
  try {
    const [member] = await executeBatch(executor, [
      {
        text: `INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type, created_at, updated_at)
               SELECT $1, $2, $3, 'user', $4, $4
                WHERE NOT EXISTS (SELECT 1 FROM membership_organization_members WHERE org_id = $2 AND subject_id = $3)
               RETURNING id`,
        params: [input.memberId, input.orgId, input.subjectId, at],
      },
      {
        text: `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, scope_ref, created_at)
               SELECT $1, $2, $3, 'user', $4, 'organization', NULL, $5
                WHERE EXISTS (SELECT 1 FROM membership_organization_members WHERE id = $6)`,
        params: [input.roleAssignmentId, input.orgId, input.subjectId, input.role, at, input.memberId],
      },
      ...input.record((n) => ({ where: `EXISTS (SELECT 1 FROM membership_organization_members WHERE id = $${n})`, params: [input.memberId] })),
    ]);
    return { ok: true, value: (member?.rows.length ?? 0) > 0 };
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: true, value: false };
    return { ok: false, error: { kind: "internal", message: "Failed to join the organization" } };
  }
}
