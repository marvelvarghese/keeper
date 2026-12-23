// A member's role in the workspace changes in one batch: the old role ends and
// the new one starts, or neither. D1 has no transaction, and in between the
// person could be removed, or the other owner could go.

import { executeBatch, type SqlExecutor } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import type { RecordGroupChange } from "./groups.js";
import type { MembershipResult } from "./types.js";

export interface ChangeOrganizationRoleInput {
  id: Uuid;
  orgId: Uuid;
  subjectId: string;
  role: string;
  /** Whoever asks is an owner: only they change an owner's role. */
  byOwner: boolean;
  at: Date;
  record: RecordGroupChange;
}

export type ChangeOrganizationRoleOutcome = "changed" | "not_a_member" | "owners_only" | "last_owner";

const OWNER = `role = 'owner' AND scope_kind = 'organization' AND revoked_at IS NULL`;
const THEIRS = `org_id = $1 AND subject_id = $2 AND scope_kind = 'organization' AND revoked_at IS NULL`;
const MEMBER = `EXISTS (SELECT 1 FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2 AND status = 'active')`;
const IS_OWNER = `EXISTS (SELECT 1 FROM membership_role_assignments o WHERE o.org_id = $1 AND o.subject_id = $2 AND o.${OWNER.replace(/ AND /g, " AND o.")})`;
const ANOTHER_OWNER = `EXISTS (SELECT 1 FROM membership_role_assignments o
  JOIN membership_organization_members om ON om.org_id = o.org_id AND om.subject_id = o.subject_id AND om.status = 'active'
 WHERE o.org_id = $1 AND o.subject_id <> $2 AND o.${OWNER.replace(/ AND /g, " AND o.")})`;

export async function changeOrganizationRole(executor: SqlExecutor, input: ChangeOrganizationRoleInput): Promise<MembershipResult<ChangeOrganizationRoleOutcome>> {
  const { id, orgId, subjectId, role, byOwner, record } = input;
  const at = input.at.toISOString();
  const who = [orgId, subjectId];
  try {
    // The first ends nothing when it may not; the second starts nothing while a role still stands.
    const results = await executeBatch(executor, [
      {
        text: `UPDATE membership_role_assignments SET revoked_at = $3
                WHERE ${THEIRS} AND ${MEMBER} AND (NOT ${IS_OWNER} OR ($4 = 1 AND ($5 = 'owner' OR ${ANOTHER_OWNER})))`,
        params: [...who, at, byOwner ? 1 : 0, role],
      },
      {
        text: `INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind, created_at)
               SELECT $3, org_id, subject_id, subject_type, $4, 'organization', $5 FROM membership_organization_members
                WHERE org_id = $1 AND subject_id = $2 AND status = 'active' AND NOT EXISTS (SELECT 1 FROM membership_role_assignments WHERE ${THEIRS})
               RETURNING id`,
        params: [...who, id, role, at],
      },
      ...record((n) => ({ where: `EXISTS (SELECT 1 FROM membership_role_assignments WHERE id = $${n})`, params: [id] })),
      { text: `SELECT 1 AS one FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2 AND status = 'active'`, params: who },
    ]);
    if ((results[1]?.rows.length ?? 0) > 0) return { ok: true, value: "changed" };
    if ((results.at(-1)?.rows.length ?? 0) === 0) return { ok: true, value: "not_a_member" };
    return { ok: true, value: byOwner ? "last_owner" : "owners_only" };
  } catch (err) {
    console.error("[membership] Failed to change a role", { name: typeof (err as { name?: unknown })?.name === "string" ? (err as Error).name : undefined });
    return { ok: false, error: { kind: "internal", message: "Failed to change the role" } };
  }
}
