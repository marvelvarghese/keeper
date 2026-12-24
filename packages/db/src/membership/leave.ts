// keeper-teams KT-7: a person leaves the workspace. Their row, roles, groups
// and the entries that say so are one batch, all of it or none: D1 has no
// transaction, and a removal left half done cannot be told from a done one.
//
// The API keys they made end with it, and so do those made with these: with one
// kept they could invite themselves back. Keys are identity's, in the same
// database, and are ended here because only this batch knows they are gone.
//
// KR-25: so are the shares of the workspace's pages with their account's email
// address. A share made to it afterwards is somebody's own decision, and stays.

import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import { uuidFromPublicId, type Uuid } from "../ids/index.js";
import type { RecordGroupChange, SubjectGroups } from "./groups.js";
import type { ProjectMemberRole } from "./project-members.js";
import type { MembershipResult } from "./types.js";

/** What somebody has as they leave. */
export interface Leaving {
  memberId: string;
  subjectType: string;
  joinedAt: Date;
  roles: Array<{ role: string; scopeKind: string; scopeRef: string | null }>;
  /** `kept`: their row in it stays, and counts again if they come back. */
  groups: Array<{ id: string; name: string; kept: boolean }>;
  /** What those groups gave them, kept or not. */
  projectRoles: SubjectGroups["projectRoles"];
  /** The projects (bare UUIDs) nobody owns once they are gone. */
  ownerless: string[];
  /** How many pages are shared with their email address: those shares end with it (KR-25). */
  emailShares: number;
}

/** An API key that worked until its maker left. */
export interface LeavingKey {
  id: string;
  label: string;
  prefix: string;
  projectId: string | null;
}

/** `since` marks the removal: it stays the same until they are let in again. `closedPages` were shared with their email. */
export type LeaveOutcome = { kind: "left"; was: Leaving; since: string; closedPages: string[] } | { kind: "last_owner" } | { kind: "not_a_member"; since: string };

export interface LeaveInput {
  orgId: Uuid;
  subjectId: string;
  at: Date;
  /** An owner stays, even when there is another: `last_owner` is then any owner. */
  keepOwner?: boolean;
  /** Leave their rows in the groups SCIM manages: the directory still has them there. A row counts only for a member. */
  keepManagedGroups?: boolean;
  /** Revokes the invitations waiting for this email too, beside those for their account's own (KR-27). */
  email?: string | null;
  /** The `since` this answered before. While it still holds, an invitation is from after it: somebody's own decision, which stays. */
  done?: string | null;
  /** The id of a row for somebody who has none. It says they are out, so only an invitation or the directory lets them in. */
  barAs?: string;
  /** The entries of the removal. The first ones are written with it whatever happens; put its own first. */
  record: (was: Leaving) => RecordGroupChange[];
  recordInvitation?: (invitation: { id: string; role: string }) => RecordGroupChange;
  recordKey?: (key: LeavingKey) => RecordGroupChange;
  /** The bare id of the person or key that removes them, for the keys' `revoked_by`. */
  by?: Uuid | null;
}

/** How often somebody may be let in or taken out by others meanwhile, before this says it could not. */
const TRIES = 3;
/** Entries written in the batch. A person with more groups and teamspaces than this has the rest written after it. */
const ENTRIES_MAX = 200;

const OWNER = `ra.role = 'owner' AND ra.scope_kind = 'organization' AND ra.revoked_at IS NULL`;
const member = (n: number) => `EXISTS (SELECT 1 FROM membership_organization_members WHERE org_id = $${n} AND subject_id = $${n + 1} AND status = 'active')`;
const gone = (n: number) => `NOT ${member(n)}`;
const noOwner = (n: number) => `NOT EXISTS (SELECT 1 FROM membership_role_assignments ra WHERE ra.org_id = $${n} AND ra.subject_id = $${n + 1} AND ${OWNER})`;
/** They are a member, and not an owner. Asked in the batch, so somebody made an owner meanwhile stays. */
const memberNotOwner = (n: number) => `${member(n)} AND ${noOwner(n)}`;
/** They are a member, and not the only owner. Asked in the batch, so of two owners who go at once one stays. */
const memberNotOnlyOwner = (n: number) => `${member(n)}
      AND (${noOwner(n)}
           OR EXISTS (SELECT 1 FROM membership_role_assignments ra
                        JOIN membership_organization_members om ON om.org_id = ra.org_id AND om.subject_id = ra.subject_id AND om.status = 'active'
                       WHERE ra.org_id = $${n} AND ra.subject_id <> $${n + 1} AND ${OWNER}))`;
const PENDING = `status = 'pending' AND revoked_at IS NULL AND accepted_at IS NULL`;

/**
 * What $2 (a bare id) made keys for in the workspace, and what was made with these keys, revoked ones in between included.
 * CROSS JOIN: SQLite keeps this order, so each step is one look in service_principals_maker_idx.
 */
const MADE = `WITH RECURSIVE made (sp) AS (
  SELECT id FROM identity_service_principals WHERE org_id = $1 AND created_by = $2
  UNION SELECT s.id FROM made CROSS JOIN identity_service_principals s ON s.org_id = $1 AND s.created_by = made.sp)`;

/** The person $n (a bare id) as a page is shared with by email. */
const byEmail = (n: number) => `(SELECT 'email:' || email_lower FROM identity_users WHERE id = $${n})`;

type Row = Record<string, unknown>;
const keyOf = (r: Row): LeavingKey => ({ id: String(r.id), label: String(r.label), prefix: String(r.key_prefix), projectId: (r.project_id as string | null) ?? null });

/**
 * Takes a person out of the workspace, their teamspaces and their groups, and ends their API keys and the
 * shares with their email address. For
 * somebody who is out already it only clears what an earlier removal left.
 */
export async function leaveOrganization(executor: SqlExecutor, input: LeaveInput): Promise<MembershipResult<LeaveOutcome>> {
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const left = await leaveOnce(executor, input);
    if (left !== "changed") return left;
  }
  return { ok: false, error: { kind: "internal", message: "Failed to remove the member" } };
}

/** `changed`: they were let in, or taken out by somebody else, after this read, so what it wrote asked the wrong thing. */
async function leaveOnce(executor: SqlExecutor, input: LeaveInput): Promise<MembershipResult<LeaveOutcome> | "changed"> {
  const { orgId, subjectId, keepManagedGroups = false } = input;
  const mayLeave = input.keepOwner ? memberNotOwner : memberNotOnlyOwner;
  const at = input.at.toISOString();
  const email = input.email?.trim().toLowerCase() ?? "";
  const who = [orgId, subjectId];
  const maker = [orgId, uuidFromPublicId(subjectId) ?? ""];
  try {
    const read = await executeBatch(executor, [
      { text: `SELECT id, subject_type, status, created_at, updated_at FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2`, params: who },
      {
        text: `SELECT r.role, r.scope_kind, r.scope_ref,
                      (r.scope_kind = 'project' AND r.subject_type = 'user' AND r.role = 'project_admin' AND NOT EXISTS (
                        SELECT 1 FROM membership_role_assignments o
                          JOIN membership_organization_members om ON om.org_id = o.org_id AND om.subject_id = o.subject_id AND om.status = 'active'
                         WHERE o.org_id = $1 AND o.scope_kind = 'project' AND o.scope_ref = r.scope_ref AND o.subject_id <> $2
                           AND o.subject_type = 'user' AND o.role = 'project_admin' AND o.revoked_at IS NULL)) AS alone
                 FROM membership_role_assignments r WHERE r.org_id = $1 AND r.subject_id = $2 AND r.revoked_at IS NULL`,
        params: who,
      },
      {
        text: `SELECT gm.group_id, g.name, g.scim_id IS NOT NULL AS managed, pr.project_id, pr.role
                 FROM membership_group_members gm
                 JOIN membership_groups g ON g.id = gm.group_id
                 LEFT JOIN membership_group_project_roles pr ON pr.group_id = gm.group_id AND pr.org_id = $1
                WHERE gm.org_id = $1 AND gm.user_id = $2`,
        params: who,
      },
      {
        text: `SELECT id, role, email_lower FROM membership_organization_invitations
                WHERE org_id = $1 AND email_lower IN ($2, (SELECT email_lower FROM identity_users WHERE id = $3)) AND ${PENDING}`,
        params: [orgId, email, maker[1]],
      },
      {
        text: `${MADE} SELECT k.id, k.label, k.key_prefix, s.project_id FROM identity_api_keys k LEFT JOIN identity_service_principals s ON s.id = k.service_principal_id
                WHERE k.org_id = $1 AND k.status = 'active' AND k.service_principal_id IN (SELECT sp FROM made)`,
        params: maker,
      },
      { text: `SELECT COUNT(*) AS n FROM kp_page_grants WHERE org_id = $1 AND principal = ${byEmail(2)}`, params: maker },
    ]);
    const [members = [], roles = [], groups = [], waiting = [], made = [], shares = []] = read.map((r) => r.rows as Row[]);

    const row = members[0];
    const active = row?.status === "active";
    const again = !active && row !== undefined && row.updated_at === input.done;
    const was: Leaving = {
      memberId: String(row?.id ?? ""),
      subjectType: String(row?.subject_type ?? "user"),
      joinedAt: new Date(String(row?.created_at ?? at)),
      roles: roles.map((r) => ({ role: String(r.role), scopeKind: String(r.scope_kind), scopeRef: (r.scope_ref as string | null) ?? null })),
      groups: [...new Map(groups.map((r) => [String(r.group_id), { id: String(r.group_id), name: String(r.name), kept: keepManagedGroups && Number(r.managed) === 1 }])).values()],
      projectRoles: groups.flatMap((r) => (r.project_id ? [{ groupId: String(r.group_id), projectId: String(r.project_id), role: r.role as ProjectMemberRole }] : [])),
      ownerless: [...new Set(roles.filter((r) => Number(r.alone) === 1).map((r) => String(r.scope_ref)))],
      emailShares: Number(shares[0]?.n ?? 0),
    };

    // What comes before their row asks whether they may go; what comes after it, whether they are gone.
    const holds = active ? mayLeave : gone;
    const entries = active ? input.record(was) : [];
    const { recordInvitation, recordKey } = input;
    const keys = made.map(keyOf);
    const keyEntries = recordKey ? keys.map((key) => ({ key, record: recordKey(key) })) : [];
    // KR-27: for somebody who was out already, one to their account's own address is from after their removal.
    const ending = again ? [] : active ? waiting : waiting.filter((r) => r.email_lower === email);
    const invitations: SqlStatement[] = ending.flatMap((r) => {
      const id = String(r.id);
      const waits = (n: number) => `EXISTS (SELECT 1 FROM membership_organization_invitations WHERE id = $${n} AND ${PENDING}) AND ${holds(n + 1)}`;
      return [
        ...(recordInvitation ? recordInvitation({ id, role: String(r.role) })((n) => ({ where: waits(n), params: [id, ...who] })) : []),
        { text: `UPDATE membership_organization_invitations SET status = 'revoked', revoked_at = $4 WHERE id = $1 AND ${PENDING} AND ${holds(2)}`, params: [id, ...who, at] },
      ];
    });
    const leaving: SqlStatement[] = active
      ? [{ text: `UPDATE membership_organization_members SET status = 'removed', updated_at = $3 WHERE org_id = $1 AND subject_id = $2 AND ${mayLeave(1)} RETURNING id`, params: [...who, at] }]
      : !row && input.barAs
        ? [
            {
              text: `INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type, status, created_at, updated_at)
                     VALUES ($3, $1, $2, 'user', 'removed', $4, $4) ON CONFLICT DO NOTHING`,
              params: [...who, input.barAs, at],
            },
          ]
        : [];
    const before: SqlStatement[] = [
      ...entries.slice(0, ENTRIES_MAX).flatMap((record) => record((n) => ({ where: mayLeave(n), params: who }))),
      ...keyEntries
        .slice(0, ENTRIES_MAX)
        .flatMap(({ key, record }) => record((n) => ({ where: `EXISTS (SELECT 1 FROM identity_api_keys WHERE id = $${n} AND status = 'active') AND ${holds(n + 1)}`, params: [key.id, ...who] }))),
      ...invitations,
    ];
    const results = await executeBatch(executor, [
      ...before,
      ...leaving,
      // Their keys' roles first: nothing left acting as a key, such as an automation, has any access.
      {
        text: `${MADE} UPDATE membership_role_assignments SET revoked_at = $3
                WHERE org_id = $1 AND revoked_at IS NULL AND subject_id IN (SELECT 'sp_' || replace(sp, '-', '') FROM made) AND ${gone(4)}`,
        params: [...maker, at, ...who],
      },
      {
        text: `${MADE} UPDATE identity_api_keys SET status = 'revoked', revoked_at = $3, revoked_by = $6, updated_at = $3
                WHERE org_id = $1 AND status = 'active' AND service_principal_id IN (SELECT sp FROM made) AND ${gone(4)}
                RETURNING id, label, key_prefix, (SELECT project_id FROM identity_service_principals s WHERE s.id = service_principal_id) AS project_id`,
        params: [...maker, at, ...who, input.by ?? null],
      },
      { text: `UPDATE membership_role_assignments SET revoked_at = $3 WHERE org_id = $1 AND subject_id = $2 AND revoked_at IS NULL AND ${gone(1)}`, params: [...who, at] },
      {
        text: `DELETE FROM membership_group_members WHERE org_id = $1 AND user_id = $2 AND ${gone(1)}${
          keepManagedGroups ? ` AND group_id IN (SELECT id FROM membership_groups WHERE org_id = $1 AND scim_id IS NULL)` : ""
        }`,
        params: who,
      },
      // KR-25, KR-27: only with the row this batch wrote. For somebody who was out already, a share is from after their removal.
      ...(active
        ? [
            // Invitations made after the read above; those before it ended with their entries.
            {
              text: `UPDATE membership_organization_invitations SET status = 'revoked', revoked_at = $4
                      WHERE org_id = $1 AND email_lower IN ($5, (SELECT email_lower FROM identity_users WHERE id = $2)) AND ${PENDING}
                      AND EXISTS (SELECT 1 FROM membership_organization_members WHERE org_id = $1 AND subject_id = $3 AND status = 'removed' AND updated_at = $4)
                      RETURNING id, role`,
              params: [...maker, subjectId, at, email],
            },
            {
              text: `DELETE FROM kp_page_grants WHERE org_id = $1 AND principal = ${byEmail(2)}
                      AND EXISTS (SELECT 1 FROM membership_organization_members WHERE org_id = $1 AND subject_id = $3 AND status = 'removed' AND updated_at = $4)
                      RETURNING page_id`,
              params: [...maker, subjectId, at],
            },
          ]
        : []),
      { text: `SELECT status, updated_at FROM membership_organization_members WHERE org_id = $1 AND subject_id = $2`, params: who },
    ]);
    const now = results.at(-1)?.rows[0] as Row | undefined;
    const since = String(now?.updated_at ?? at);
    if (now?.status === "active") return active ? { ok: true, value: { kind: "last_owner" } } : "changed";
    // Somebody else took them out after this read: the entries above were for a member, so none was written.
    const beaten = active && (results[before.length]?.rows.length ?? 0) === 0;
    // The entries of more than fit in the batch, and of keys and invitations made after this read.
    const written = new Set(beaten ? [] : keyEntries.slice(0, ENTRIES_MAX).map(({ key }) => key.id));
    const ended = (results[before.length + leaving.length + 1]?.rows ?? []) as Row[];
    const lateInvitations = active && recordInvitation ? ((results.at(-3)?.rows ?? []) as Row[]).map((r) => recordInvitation({ id: String(r.id), role: String(r.role) })) : [];
    const late = [...lateInvitations, ...(beaten ? [] : entries.slice(ENTRIES_MAX)), ...(recordKey ? ended.map(keyOf).filter((key) => !written.has(key.id)).map(recordKey) : [])];
    for (let i = 0; i < late.length; i += 25) {
      // They are out: an entry that fails here must not make it look as if they were not.
      await executeBatch(executor, late.slice(i, i + 25).flatMap((record) => record((n) => ({ where: `$${n} = 1`, params: [1] })))).catch(() =>
        console.error("[membership] Entries of a removal were not written", { memberId: was.memberId, keysRevoked: ended.map((r) => String(r.id)) }),
      );
    }
    if (beaten) return "changed";
    if (!active) return { ok: true, value: { kind: "not_a_member", since } };
    return { ok: true, value: { kind: "left", was, since, closedPages: ((results.at(-2)?.rows ?? []) as Row[]).map((r) => String(r.page_id)) } };
  } catch (err) {
    console.error("[membership] Failed to remove a member", { name: typeof (err as { name?: unknown })?.name === "string" ? (err as Error).name : undefined });
    return { ok: false, error: { kind: "internal", message: "Failed to remove the member" } };
  }
}
