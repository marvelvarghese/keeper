// keeper-teams KT-4 (design §2): workspace groups. What a group gives is read
// with who is in it, never copied to each person, so adding or removing
// someone changes what they can open on their next request.
//
// Every read of a person's groups joins the active members of the workspace:
// a row left behind by someone who is gone gives nothing.

import { isUniqueViolation } from "../d1/errors.js";
import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";
import { PROJECT_MEMBER_ROLES, type ProjectMemberRole } from "./project-members.js";
import type { MembershipResult } from "./types.js";

/** At most this many groups a workspace. */
export const GROUPS_MAX = 500;
/** At most this many people a group. */
export const GROUP_MEMBERS_MAX = 2000;
/** People changed, and named in the audit entry, a batch. */
const MEMBERS_BATCH = 100;

export interface Group {
  /** `grp_<32 hex>` */
  id: string;
  name: string;
  description: string | null;
  /** The identity provider's id when SCIM manages it: read-only in the app. */
  scimId: string | null;
  /** Active members of the workspace in it. */
  memberCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface GroupMember {
  userId: string;
  addedAt: Date;
}

/** What makes two names the same one: case, in any script, and how accents are encoded. */
export function groupNameKey(name: string): string {
  return name.normalize("NFKC").toLowerCase().normalize("NFKC");
}

/** What a person has through the groups they are in. */
export interface SubjectGroups {
  groupIds: string[];
  projectRoles: Array<{ groupId: string; projectId: string; role: ProjectMemberRole }>;
}

export interface ProjectGroup {
  groupId: string;
  name: string;
  role: ProjectMemberRole;
  addedAt: Date;
  /** Its active people (`usr_…`). */
  userIds: string[];
}

/**
 * Statements added to the batch that makes a change (its audit entry), so
 * neither lands alone. `where` holds only when the change is written; its
 * placeholders start at `$${firstParam}`.
 */
export type RecordGroupChange = (only: (firstParam: number) => { where: string; params: unknown[] }) => SqlStatement[];

export type GroupChange =
  | { kind: "done" }
  /** Nothing to do: it was so already. */
  | { kind: "unchanged" }
  | { kind: "not_found" }
  /** SCIM manages the group; its people and name change at the identity provider. */
  | { kind: "managed" }
  | { kind: "name_taken" }
  | { kind: "not_a_member" }
  | { kind: "limit" }
  /** What the caller read before deciding has changed since: read again. */
  | { kind: "stale" };

/** `scimId` is the provider's own: a group that has none does not match. */
export type ManagedGroupFilter = { by: "name" | "scimId" | "id"; value: string } | null;

export interface GroupsRepository {
  list(orgId: Uuid): Promise<MembershipResult<Group[]>>;
  get(orgId: Uuid, groupId: string): Promise<MembershipResult<Group | null>>;
  /** Its active people, in the order they were added; for SCIM, those who are off too. */
  members(orgId: Uuid, groupId: string): Promise<MembershipResult<GroupMember[]>>;
  /** The same for many live groups, by group. */
  membersOf(orgId: Uuid, groupIds: readonly string[]): Promise<MembershipResult<Map<string, GroupMember[]>>>;
  /** A page of the groups SCIM manages, by name, and how many there are. Their `memberCount` is not read. */
  listManaged(orgId: Uuid, filter: ManagedGroupFilter, offset: number, limit: number): Promise<MembershipResult<{ groups: Group[]; total: number }>>;
  /** `people` are in it from the start, those `changeMembers` would add, recorded with it: a group is made whole or not at all. */
  create(input: {
    id: string; orgId: Uuid; name: string; description: string | null; scimId?: string; actor: string; at: Date; record: RecordGroupChange;
    people?: { userIds: readonly string[]; record: (userIds: string[]) => RecordGroupChange };
  }): Promise<MembershipResult<GroupChange>>;
  /** Writes only over `was`, what the caller read (`stale` otherwise), so two changes at once both hold. */
  update(input: { id: string; orgId: Uuid; was: { name: string; description: string | null }; name: string; description: string | null; scimId?: string; at: Date; record: RecordGroupChange }): Promise<MembershipResult<GroupChange>>;
  /** Deletes the group with who is in it and its teamspace roles, recording each of `projects` it leaves. */
  remove(input: { id: string; orgId: Uuid; at: Date; projects: readonly string[]; record: RecordGroupChange; recordProject: (projectId: string) => RecordGroupChange }): Promise<MembershipResult<GroupChange>>;
  addMember(input: { groupId: string; orgId: Uuid; userId: string; actor: string; at: Date; record: RecordGroupChange }): Promise<MembershipResult<GroupChange>>;
  removeMember(input: { groupId: string; orgId: Uuid; userId: string; record: RecordGroupChange }): Promise<MembershipResult<GroupChange>>;
  /**
   * Adds and removes many people. Those who are not active members of the
   * workspace (for SCIM, those who have never been in it) are left out, and those there (or gone) already are left alone.
   * `limit` before anything is written; else `done` when somebody was. Each
   * batch of people is recorded with its change.
   */
  changeMembers(input: { groupId: string; orgId: Uuid; add: readonly string[]; remove: readonly string[]; actor: string; at: Date; record: (userIds: string[], added: boolean) => RecordGroupChange }): Promise<MembershipResult<GroupChange>>;
  /** The role the group has in the project, or null. */
  projectRole(orgId: Uuid, projectId: string, groupId: string): Promise<MembershipResult<ProjectMemberRole | null>>;
  /** `was` is the role the caller read (`stale` when it is another by now), here and in the next. */
  setProjectRole(input: { groupId: string; orgId: Uuid; projectId: string; was: ProjectMemberRole | null; role: ProjectMemberRole; actor: string; at: Date; record: RecordGroupChange }): Promise<MembershipResult<GroupChange>>;
  removeProjectRole(input: { groupId: string; orgId: Uuid; projectId: string; was: ProjectMemberRole | null; record: RecordGroupChange }): Promise<MembershipResult<GroupChange>>;
  /** The projects the group has a role in. */
  projectsOf(orgId: Uuid, groupId: string): Promise<MembershipResult<string[]>>;
  groupsOfProject(orgId: Uuid, projectId: string): Promise<MembershipResult<ProjectGroup[]>>;
  /** The groups an active member is in, and the teamspace roles those give. */
  ofSubject(orgId: Uuid, userId: string): Promise<MembershipResult<SubjectGroups>>;
  /** The live ones of these groups. */
  existing(orgId: Uuid, groupIds: readonly string[]): Promise<MembershipResult<Group[]>>;
}

type Row = Record<string, unknown>;

const ACTIVE = (user: string, org = "$1") => `EXISTS (SELECT 1 FROM membership_organization_members om
            WHERE om.org_id = ${org} AND om.subject_id = ${user} AND om.subject_type = 'user' AND om.status = 'active')`;
/** Has a row in the workspace, whether they are in it now or not. */
const KNOWN = (user: string, org = "$1") => `EXISTS (SELECT 1 FROM membership_organization_members om
            WHERE om.org_id = ${org} AND om.subject_id = ${user} AND om.subject_type = 'user')`;
const LIVE = `EXISTS (SELECT 1 FROM membership_groups g WHERE g.org_id = $1 AND g.id = $2 AND g.deleted_at IS NULL)`;

const COLUMNS = `g.id, g.name, g.description, g.scim_id, g.created_at, g.updated_at,
                 (SELECT COUNT(*) FROM membership_group_members gm
                   WHERE gm.group_id = g.id AND ${ACTIVE("gm.user_id")}) AS member_count`;

function failure(message: string, cause: unknown): MembershipResult<never> {
  const e = cause as { name?: unknown; message?: unknown };
  console.error(`[groups] ${message}`, {
    name: typeof e?.name === "string" ? e.name : undefined,
    message: typeof e?.message === "string" ? e.message : undefined,
  });
  return { ok: false, error: { kind: "internal", message } };
}

function mapGroup(row: Row): Group {
  return {
    id: String(row.id),
    name: String(row.name),
    description: (row.description as string | null) ?? null,
    scimId: (row.scim_id as string | null) ?? null,
    memberCount: Number(row.member_count ?? 0),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function subjectGroups(rows: readonly Row[]): SubjectGroups {
  const groupIds = new Set<string>();
  const projectRoles: SubjectGroups["projectRoles"] = [];
  for (const row of rows) {
    const groupId = String(row.group_id);
    groupIds.add(groupId);
    if (row.project_id) projectRoles.push({ groupId, projectId: String(row.project_id), role: row.role as ProjectMemberRole });
  }
  return { groupIds: [...groupIds], projectRoles };
}

/**
 * `managed`: the repository of SCIM (KT-7), which changes the groups the
 * identity provider manages and no others; without it, the others and not
 * those. Reads see both. SCIM also sees, adds and removes people who are out
 * of the workspace now: the directory has them in the group while they are
 * off, and says nothing more of it when they are back.
 */
export function createGroupsRepository(executor: SqlExecutor, { managed = false }: { managed?: boolean } = {}): GroupsRepository {
  const MINE = managed ? "IS NOT NULL" : "IS NULL";
  const PRESENT = managed ? KNOWN : ACTIVE;
  const EDITABLE = `EXISTS (SELECT 1 FROM membership_groups g WHERE g.org_id = $1 AND g.id = $2 AND g.deleted_at IS NULL AND g.scim_id ${MINE})`;
  async function find(orgId: string, groupId: string): Promise<Group | null> {
    const { rows } = await executor.execute<Row>(`SELECT ${COLUMNS} FROM membership_groups g WHERE g.org_id = $1 AND g.id = $2 AND g.deleted_at IS NULL`, [orgId, groupId]);
    return rows[0] ? mapGroup(rows[0]) : null;
  }
  /** Why a change that needs an editable group wrote nothing. */
  async function refusal(orgId: string, groupId: string): Promise<GroupChange | null> {
    const group = await find(orgId, groupId);
    if (!group) return { kind: "not_found" };
    if (managed) return group.scimId === null ? { kind: "not_found" } : null;
    return group.scimId === null ? null : { kind: "managed" };
  }
  const done: MembershipResult<GroupChange> = { ok: true, value: { kind: "done" } };
  // `+`: by the group's own index. SQLite would take the one of the whole workspace's people.
  const peopleOf = (group: string) => `SELECT gm.group_id, gm.user_id, gm.added_at FROM membership_group_members gm
            WHERE +gm.org_id = $1 AND gm.group_id ${group} AND ${PRESENT("gm.user_id")}`;
  const mapMember = (r: Row): GroupMember => ({ userId: String(r.user_id), addedAt: new Date(String(r.added_at)) });

  return {
    async list(orgId) {
      try {
        const { rows } = await executor.execute<Row>(
          `SELECT ${COLUMNS} FROM membership_groups g WHERE g.org_id = $1 AND g.deleted_at IS NULL ORDER BY g.name COLLATE NOCASE, g.id`,
          [orgId],
        );
        return { ok: true, value: rows.map(mapGroup) };
      } catch (err) {
        return failure("Failed to list groups", err);
      }
    },

    async get(orgId, groupId) {
      try {
        return { ok: true, value: await find(orgId, groupId) };
      } catch (err) {
        return failure("Failed to read a group", err);
      }
    },

    async members(orgId, groupId) {
      try {
        const { rows } = await executor.execute<Row>(
          `${peopleOf("= $2")} AND ${LIVE} ORDER BY gm.added_at, gm.user_id`,
          [orgId, groupId],
        );
        return { ok: true, value: rows.map(mapMember) };
      } catch (err) {
        return failure("Failed to list a group's people", err);
      }
    },

    async membersOf(orgId, groupIds) {
      const members = new Map<string, GroupMember[]>(groupIds.map((id) => [id, []]));
      if (groupIds.length === 0) return { ok: true, value: members };
      try {
        const { rows } = await executor.execute<Row>(`${peopleOf("IN (SELECT value FROM json_each($2))")} ORDER BY gm.added_at, gm.user_id`, [orgId, JSON.stringify(groupIds)]);
        for (const row of rows) members.get(String(row.group_id))?.push(mapMember(row));
        return { ok: true, value: members };
      } catch (err) {
        return failure("Failed to list the groups' people", err);
      }
    },

    async listManaged(orgId, filter, offset, limit) {
      try {
        const by = { name: "g.name_key = $2", scimId: "g.scim_id = $2 AND g.scim_id <> g.id", id: "g.id = $2" };
        const where = `g.org_id = $1 AND g.deleted_at IS NULL AND g.scim_id IS NOT NULL${filter ? ` AND ${by[filter.by]}` : ""}`;
        const params = filter ? [orgId, filter.by === "name" ? groupNameKey(filter.value) : filter.value] : [orgId];
        const n = params.length;
        const [count, page] = await executeBatch(executor, [
          { text: `SELECT COUNT(*) AS n FROM membership_groups g WHERE ${where}`, params },
          {
            text: `SELECT g.id, g.name, g.description, g.scim_id, g.created_at, g.updated_at FROM membership_groups g
                    WHERE ${where} ORDER BY g.name COLLATE NOCASE, g.id LIMIT $${n + 1} OFFSET $${n + 2}`,
            params: [...params, limit, offset],
          },
        ]);
        return { ok: true, value: { total: Number((count?.rows[0] as Row | undefined)?.n ?? 0), groups: ((page?.rows ?? []) as Row[]).map(mapGroup) } };
      } catch (err) {
        return failure("Failed to list groups", err);
      }
    },

    async create({ id, orgId, name, description, scimId, actor, at, record, people }) {
      try {
        let joining: string[] = [];
        if (people && people.userIds.length > 0) {
          const { rows } = await executor.execute<Row>(`SELECT DISTINCT j.value AS user_id FROM json_each($2) j WHERE ${PRESENT("j.value")}`, [orgId, JSON.stringify(people.userIds)]);
          joining = rows.map((r) => String(r.user_id));
          if (joining.length > GROUP_MEMBERS_MAX) return { ok: true, value: { kind: "limit" } };
        }
        const made = (n: number) => ({ where: `EXISTS (SELECT 1 FROM membership_groups WHERE id = $${n})`, params: [id] });
        const [inserted] = await executeBatch(executor, [
          {
            text: `INSERT INTO membership_groups (id, org_id, name, name_key, description, scim_id, created_by, created_at, updated_at)
                   SELECT $2, $1, $3, $7, $4, $8, $5, $6, $6
                    WHERE (SELECT COUNT(*) FROM membership_groups WHERE org_id = $1 AND deleted_at IS NULL) < ${GROUPS_MAX}
                   RETURNING id`,
            params: [orgId, id, name, description, actor, at.toISOString(), groupNameKey(name), scimId ?? null],
          },
          ...record(made),
          ...Array.from({ length: Math.ceil(joining.length / MEMBERS_BATCH) }, (_, i) => joining.slice(i * MEMBERS_BATCH, (i + 1) * MEMBERS_BATCH)).flatMap((ids) => [
            {
              text: `INSERT INTO membership_group_members (group_id, org_id, user_id, added_by, added_at)
                     SELECT $1, $2, value, $4, $5 FROM json_each($3) WHERE ${made(1).where}`,
              params: [id, orgId, JSON.stringify(ids), actor, at.toISOString()],
            },
            ...people!.record(ids)(made),
          ]),
        ]);
        return (inserted?.rows.length ?? 0) > 0 ? done : { ok: true, value: { kind: "limit" } };
      } catch (err) {
        if (isUniqueViolation(err)) return { ok: true, value: { kind: "name_taken" } };
        return failure("Failed to create a group", err);
      }
    },

    async update({ id, orgId, was, name, description, scimId, at, record }) {
      try {
        // The entry goes first, while what it depends on still stands.
        const results = await executeBatch(executor, [
          ...record((n) => ({
            where: `EXISTS (SELECT 1 FROM membership_groups WHERE org_id = $${n} AND id = $${n + 1} AND deleted_at IS NULL AND scim_id ${MINE}
                             AND name = $${n + 2} AND description IS $${n + 3})`,
            params: [orgId, id, was.name, was.description],
          })),
          {
            text: `UPDATE membership_groups SET name = $3, name_key = $6, description = $4, scim_id = COALESCE($9, scim_id), updated_at = $5
                    WHERE org_id = $1 AND id = $2 AND deleted_at IS NULL AND scim_id ${MINE} AND name = $7 AND description IS $8 RETURNING id`,
            params: [orgId, id, name, description, at.toISOString(), groupNameKey(name), was.name, was.description, scimId ?? null],
          },
        ]);
        if ((results.at(-1)?.rows.length ?? 0) > 0) return done;
        return { ok: true, value: (await refusal(orgId, id)) ?? { kind: "stale" } };
      } catch (err) {
        if (isUniqueViolation(err)) return { ok: true, value: { kind: "name_taken" } };
        return failure("Failed to change a group", err);
      }
    },

    async remove({ id, orgId, at, projects, record, recordProject }) {
      try {
        const results = await executeBatch(executor, [
          ...record((n) => ({ where: `EXISTS (SELECT 1 FROM membership_groups WHERE org_id = $${n} AND id = $${n + 1} AND deleted_at IS NULL AND scim_id ${MINE})`, params: [orgId, id] })),
          ...projects.flatMap((projectId) =>
            recordProject(projectId)((n) => ({
              where: `EXISTS (SELECT 1 FROM membership_group_project_roles pr JOIN membership_groups g ON g.id = pr.group_id
                       WHERE g.org_id = $${n} AND g.id = $${n + 1} AND g.deleted_at IS NULL AND g.scim_id ${MINE} AND pr.project_id = $${n + 2})`,
              params: [orgId, id, projectId],
            })),
          ),
          { text: `DELETE FROM membership_group_members WHERE group_id = $2 AND ${EDITABLE}`, params: [orgId, id] },
          { text: `DELETE FROM membership_group_project_roles WHERE group_id = $2 AND ${EDITABLE}`, params: [orgId, id] },
          {
            text: `UPDATE membership_groups SET deleted_at = $3, updated_at = $3
                    WHERE org_id = $1 AND id = $2 AND deleted_at IS NULL AND scim_id ${MINE} RETURNING id`,
            params: [orgId, id, at.toISOString()],
          },
        ]);
        if ((results.at(-1)?.rows.length ?? 0) > 0) return done;
        return { ok: true, value: (await refusal(orgId, id)) ?? { kind: "not_found" } };
      } catch (err) {
        return failure("Failed to delete a group", err);
      }
    },

    async addMember({ groupId, orgId, userId, actor, at, record }) {
      try {
        // The entry goes first and asks what the insert asks, so it is written
        // only with it.
        const may = (org: string, group: string, user: string) => `EXISTS (SELECT 1 FROM membership_groups g
                      WHERE g.org_id = ${org} AND g.id = ${group} AND g.deleted_at IS NULL AND g.scim_id ${MINE})
                    AND ${ACTIVE(user, org)}
                    AND NOT EXISTS (SELECT 1 FROM membership_group_members WHERE group_id = ${group} AND user_id = ${user})
                    AND (SELECT COUNT(*) FROM membership_group_members WHERE group_id = ${group}) < ${GROUP_MEMBERS_MAX}`;
        const results = await executeBatch(executor, [
          ...record((n) => ({ where: may(`$${n}`, `$${n + 1}`, `$${n + 2}`), params: [orgId, groupId, userId] })),
          {
            text: `INSERT INTO membership_group_members (group_id, org_id, user_id, added_by, added_at)
                   SELECT $2, $1, $3, $4, $5 WHERE ${may("$1", "$2", "$3")} RETURNING user_id`,
            params: [orgId, groupId, userId, actor, at.toISOString()],
          },
        ]);
        if ((results.at(-1)?.rows.length ?? 0) > 0) return done;
        const refused = await refusal(orgId, groupId);
        if (refused) return { ok: true, value: refused };
        const { rows } = await executor.execute<Row>(
          `SELECT ${ACTIVE("$3")} AS member, EXISTS (SELECT 1 FROM membership_group_members WHERE group_id = $2 AND user_id = $3) AS here`,
          [orgId, groupId, userId],
        );
        return { ok: true, value: { kind: !Number(rows[0]?.member) ? "not_a_member" : Number(rows[0]?.here) ? "unchanged" : "limit" } };
      } catch (err) {
        return failure("Failed to add a person to a group", err);
      }
    },

    async removeMember({ groupId, orgId, userId, record }) {
      try {
        const results = await executeBatch(executor, [
          ...record((n) => ({
            where: `EXISTS (SELECT 1 FROM membership_group_members gm JOIN membership_groups g ON g.id = gm.group_id
                     WHERE g.org_id = $${n} AND g.id = $${n + 1} AND g.deleted_at IS NULL AND g.scim_id ${MINE} AND gm.user_id = $${n + 2})`,
            params: [orgId, groupId, userId],
          })),
          { text: `DELETE FROM membership_group_members WHERE group_id = $2 AND user_id = $3 AND ${EDITABLE} RETURNING user_id`, params: [orgId, groupId, userId] },
        ]);
        if ((results.at(-1)?.rows.length ?? 0) > 0) return done;
        return { ok: true, value: (await refusal(orgId, groupId)) ?? { kind: "not_found" } };
      } catch (err) {
        return failure("Failed to remove a person from a group", err);
      }
    },

    async changeMembers({ groupId, orgId, add, remove, actor, at, record }) {
      try {
        const refused = await refusal(orgId, groupId);
        if (refused) return { ok: true, value: refused };
        const { rows } = await executor.execute<Row>(
          `SELECT j.value AS user_id, 1 AS adding FROM json_each($3) j
            WHERE ${PRESENT("j.value")} AND NOT EXISTS (SELECT 1 FROM membership_group_members WHERE group_id = $2 AND user_id = j.value)
           UNION ALL
           SELECT gm.user_id, 0 FROM membership_group_members gm WHERE gm.group_id = $2 AND gm.user_id IN (SELECT value FROM json_each($4))`,
          [orgId, groupId, JSON.stringify(add), JSON.stringify(remove)],
        );
        const joining = rows.filter((r) => Number(r.adding) === 1).map((r) => String(r.user_id));
        const leaving = rows.filter((r) => Number(r.adding) === 0).map((r) => String(r.user_id));
        if (joining.length + leaving.length === 0) return { ok: true, value: { kind: "unchanged" } };
        const count = await executor.execute<Row>(`SELECT COUNT(*) AS n FROM membership_group_members WHERE group_id = $1`, [groupId]);
        if (Number(count.rows[0]?.n) - leaving.length + joining.length > GROUP_MEMBERS_MAX) return { ok: true, value: { kind: "limit" } };
        const mine = (org: string, group: string) => `EXISTS (SELECT 1 FROM membership_groups g WHERE g.org_id = ${org} AND g.id = ${group} AND g.deleted_at IS NULL AND g.scim_id ${MINE})`;
        let changed = false;
        for (let i = 0; i < leaving.length; i += MEMBERS_BATCH) {
          const ids = leaving.slice(i, i + MEMBERS_BATCH);
          const list = JSON.stringify(ids);
          const results = await executeBatch(executor, [
            ...record(ids, false)((n) => ({
              where: `${mine(`$${n}`, `$${n + 1}`)} AND EXISTS (SELECT 1 FROM membership_group_members WHERE group_id = $${n + 1} AND user_id IN (SELECT value FROM json_each($${n + 2})))`,
              params: [orgId, groupId, list],
            })),
            { text: `DELETE FROM membership_group_members WHERE group_id = $2 AND user_id IN (SELECT value FROM json_each($3)) AND ${EDITABLE} RETURNING user_id`, params: [orgId, groupId, list] },
          ]);
          changed ||= (results.at(-1)?.rows.length ?? 0) > 0;
        }
        for (let i = 0; i < joining.length; i += MEMBERS_BATCH) {
          const ids = joining.slice(i, i + MEMBERS_BATCH);
          const list = JSON.stringify(ids);
          const may = (org: string, group: string) => `${PRESENT("j.value", org)} AND NOT EXISTS (SELECT 1 FROM membership_group_members WHERE group_id = ${group} AND user_id = j.value)`;
          const results = await executeBatch(executor, [
            ...record(ids, true)((n) => ({
              where: `${mine(`$${n}`, `$${n + 1}`)} AND EXISTS (SELECT 1 FROM json_each($${n + 2}) j WHERE ${may(`$${n}`, `$${n + 1}`)})`,
              params: [orgId, groupId, list],
            })),
            {
              text: `INSERT INTO membership_group_members (group_id, org_id, user_id, added_by, added_at)
                     SELECT $2, $1, j.value, $4, $5 FROM json_each($3) j WHERE ${EDITABLE} AND ${may("$1", "$2")} RETURNING user_id`,
              params: [orgId, groupId, list, actor, at.toISOString()],
            },
          ]);
          changed ||= (results.at(-1)?.rows.length ?? 0) > 0;
        }
        return { ok: true, value: { kind: changed ? "done" : "unchanged" } };
      } catch (err) {
        return failure("Failed to change a group's people", err);
      }
    },

    async projectRole(orgId, projectId, groupId) {
      try {
        const { rows } = await executor.execute<Row>(
          `SELECT role FROM membership_group_project_roles WHERE org_id = $1 AND project_id = $2 AND group_id = $3`,
          [orgId, projectId, groupId],
        );
        return { ok: true, value: rows[0] ? (rows[0].role as ProjectMemberRole) : null };
      } catch (err) {
        return failure("Failed to read a group's teamspace role", err);
      }
    },

    async setProjectRole({ groupId, orgId, projectId, was, role, actor, at, record }) {
      try {
        const may = (org: string, group: string, project: string, wanted: string, before: string) => `EXISTS (SELECT 1 FROM membership_groups g
                      WHERE g.org_id = ${org} AND g.id = ${group} AND g.deleted_at IS NULL)
                    AND ${wanted} IS NOT ${before}
                    AND (SELECT role FROM membership_group_project_roles WHERE group_id = ${group} AND project_id = ${project}) IS ${before}`;
        const results = await executeBatch(executor, [
          ...record((n) => ({ where: may(`$${n}`, `$${n + 1}`, `$${n + 2}`, `$${n + 3}`, `$${n + 4}`), params: [orgId, groupId, projectId, role, was] })),
          {
            text: `INSERT INTO membership_group_project_roles (group_id, org_id, project_id, role, added_by, added_at)
                   SELECT $2, $1, $3, $4, $5, $6 WHERE ${may("$1", "$2", "$3", "$4", "$7")}
                   ON CONFLICT (group_id, project_id) DO UPDATE SET role = excluded.role
                   RETURNING role`,
            params: [orgId, groupId, projectId, role, actor, at.toISOString(), was],
          },
        ]);
        if ((results.at(-1)?.rows.length ?? 0) > 0) return done;
        return { ok: true, value: { kind: !(await find(orgId, groupId)) ? "not_found" : was === role ? "unchanged" : "stale" } };
      } catch (err) {
        return failure("Failed to give a group a teamspace role", err);
      }
    },

    async removeProjectRole({ groupId, orgId, projectId, was, record }) {
      try {
        if (was === null) return { ok: true, value: { kind: "not_found" } };
        const results = await executeBatch(executor, [
          ...record((n) => ({
            where: `EXISTS (SELECT 1 FROM membership_group_project_roles WHERE org_id = $${n} AND group_id = $${n + 1} AND project_id = $${n + 2} AND role = $${n + 3})`,
            params: [orgId, groupId, projectId, was],
          })),
          { text: `DELETE FROM membership_group_project_roles WHERE org_id = $1 AND group_id = $2 AND project_id = $3 AND role = $4 RETURNING role`, params: [orgId, groupId, projectId, was] },
        ]);
        return (results.at(-1)?.rows.length ?? 0) > 0 ? done : { ok: true, value: { kind: "stale" } };
      } catch (err) {
        return failure("Failed to take a group out of a teamspace", err);
      }
    },

    async projectsOf(orgId, groupId) {
      try {
        const { rows } = await executor.execute<Row>(`SELECT project_id FROM membership_group_project_roles WHERE org_id = $1 AND group_id = $2`, [orgId, groupId]);
        return { ok: true, value: rows.map((r) => String(r.project_id)) };
      } catch (err) {
        return failure("Failed to list a group's teamspaces", err);
      }
    },

    async groupsOfProject(orgId, projectId) {
      try {
        const { rows } = await executor.execute<Row>(
          `SELECT g.id, g.name, pr.role, pr.added_at,
                  (SELECT json_group_array(gm.user_id) FROM membership_group_members gm
                    WHERE gm.group_id = g.id AND ${ACTIVE("gm.user_id")}) AS users
             FROM membership_group_project_roles pr
             JOIN membership_groups g ON g.id = pr.group_id AND g.org_id = $1 AND g.deleted_at IS NULL
            WHERE pr.org_id = $1 AND pr.project_id = $2
            ORDER BY g.name COLLATE NOCASE, g.id`,
          [orgId, projectId],
        );
        return {
          ok: true,
          value: rows.map((r) => ({
            groupId: String(r.id),
            name: String(r.name),
            role: r.role as ProjectMemberRole,
            addedAt: new Date(String(r.added_at)),
            userIds: (JSON.parse(String(r.users ?? "[]")) as unknown[]).map(String),
          })),
        };
      } catch (err) {
        return failure("Failed to list a teamspace's groups", err);
      }
    },

    async ofSubject(orgId, userId) {
      try {
        const { rows } = await executor.execute<Row>(
          `SELECT gm.group_id, pr.project_id, pr.role
             FROM membership_group_members gm
             JOIN membership_groups g ON g.id = gm.group_id AND g.org_id = $1 AND g.deleted_at IS NULL
             LEFT JOIN membership_group_project_roles pr ON pr.group_id = g.id AND pr.org_id = $1
            WHERE gm.org_id = $1 AND gm.user_id = $2 AND ${ACTIVE("$2")}
            ORDER BY gm.group_id, pr.project_id`,
          [orgId, userId],
        );
        return { ok: true, value: subjectGroups(rows) };
      } catch (err) {
        return failure("Failed to read a person's groups", err);
      }
    },

    async existing(orgId, groupIds) {
      try {
        const { rows } = await executor.execute<Row>(
          `SELECT ${COLUMNS} FROM membership_groups g WHERE g.org_id = $1 AND g.deleted_at IS NULL AND g.id IN (SELECT value FROM json_each($2))`,
          [orgId, JSON.stringify(groupIds)],
        );
        return { ok: true, value: rows.map(mapGroup) };
      } catch (err) {
        return failure("Failed to look groups up", err);
      }
    },
  };
}

/** The higher of two roles, null being none. */
export function higherRole(a: ProjectMemberRole | null, b: ProjectMemberRole): ProjectMemberRole {
  return a === null || PROJECT_MEMBER_ROLES.indexOf(b) < PROJECT_MEMBER_ROLES.indexOf(a) ? b : a;
}
