// Databases (keeper-databases KD-1, design §1): kp_databases, kp_db_properties,
// kp_row_values, kp_row_people and kp_db_views, migration 360. Every query is
// scoped by organization. What may be written, and by whom, is pages-worker's
// decision; this module stores it, with the typed copies of every value.

import type { PropertyConfig, PropertyType, PropertyValue, ViewConfig, ViewType } from "@saas/contracts/databases";
import { STATUS_GROUPS } from "@saas/contracts/databases";
import type { SqlExecutor, SqlStatement } from "../d1/executor.js";
import { executeBatch } from "../d1/executor.js";
import { selectWhereIn } from "../d1/in-list.js";
import type { PagesResult } from "../pages/types.js";
import { typedColumns } from "./values.js";
import { githubStatement, type GithubMode } from "./github.js";

export { checkValue, typedColumns, type TypedColumns, type ValueCheck } from "./values.js";
export * from "./automations.js";
export * from "./slack.js";
export * from "./note-posts.js";
export * from "./github.js";
export * from "./knowledge.js";
export * as fills from "./fills.js";
export * as relations from "./relations.js";
export type { Relation, RelationSide, LinkChange, LinkedRow } from "./relations.js";

type Row = Record<string, unknown>;

export interface DbProperty {
  id: string;
  orgId: string;
  databaseId: string;
  name: string;
  type: PropertyType;
  config: PropertyConfig;
  position: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface DbView {
  id: string;
  orgId: string;
  databaseId: string;
  name: string;
  type: ViewType;
  config: ViewConfig;
  position: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface DbDatabase {
  pageId: string;
  orgId: string;
  inline: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewProperty {
  id: string;
  name: string;
  type: PropertyType;
  config: PropertyConfig;
  position: string;
}

export interface NewView {
  id: string;
  name: string;
  type: ViewType;
  config: ViewConfig;
  position: string;
}

/** One value to write: the property it is for, and the value (null clears it). */
export interface ValueWrite {
  property: Pick<DbProperty, "id" | "type" | "config">;
  value: Exclude<PropertyValue, null> | null;
}

export interface DatabasesRepository {
  /** The kp_databases row and its first properties and views, in one batch. The page itself is written by the caller. */
  createDatabase(
    orgId: string,
    pageId: string,
    input: { inline: boolean; properties: NewProperty[]; views: NewView[]; now: Date },
  ): Promise<PagesResult<DbDatabase>>;
  getDatabase(orgId: string, pageId: string): Promise<PagesResult<DbDatabase>>;
  listProperties(orgId: string, databaseId: string): Promise<PagesResult<DbProperty[]>>;
  insertProperty(orgId: string, databaseId: string, input: NewProperty, now: Date): Promise<PagesResult<DbProperty>>;
  /** conflict on `name` when another property has that name. */
  updateProperty(
    orgId: string,
    databaseId: string,
    id: string,
    change: { name?: string; config?: PropertyConfig; position?: string },
    now: Date,
  ): Promise<PagesResult<DbProperty>>;
  /**
   * KD-2: after a select, multi_select or status property's options changed —
   * a value naming a removed option loses it (a select or status value goes),
   * and every value's typed copies follow the new names and order. A few SQL
   * statements, whatever the number of rows.
   */
  optionRewriteStatements(orgId: string, databaseId: string, property: Pick<DbProperty, "id" | "type" | "config">): SqlStatement[];
  /** The property, its values and the people it names, in one batch. */
  deleteProperty(orgId: string, databaseId: string, id: string): Promise<PagesResult<void>>;
  listViews(orgId: string, databaseId: string): Promise<PagesResult<DbView[]>>;
  insertView(orgId: string, databaseId: string, input: NewView, now: Date): Promise<PagesResult<DbView>>;
  updateView(
    orgId: string,
    databaseId: string,
    id: string,
    change: { name?: string; config?: ViewConfig; position?: string },
    now: Date,
  ): Promise<PagesResult<DbView>>;
  deleteView(orgId: string, databaseId: string, id: string): Promise<PagesResult<void>>;
  /** The statements that write (or clear) a row's values: for a caller's batch, with the row's own update. */
  /** With `github` (KU-7), pull requests among the URLs are looked up afterwards; without, a new one is a plain link. */
  valueStatements(orgId: string, databaseId: string, pageId: string, writes: ValueWrite[], github?: GithubMode): SqlStatement[];
  writeValues(orgId: string, databaseId: string, pageId: string, writes: ValueWrite[], github?: GithubMode): Promise<PagesResult<void>>;
  /** pageId → propertyId → the stored value, for these rows. */
  readValues(orgId: string, pageIds: string[]): Promise<PagesResult<Map<string, Map<string, PropertyValue>>>>;
}

function json<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapProperty(row: Row): DbProperty {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    databaseId: String(row.database_id),
    name: String(row.name),
    type: String(row.type) as PropertyType,
    config: json<PropertyConfig>(row.config, {}),
    position: String(row.position),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function mapView(row: Row): DbView {
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    databaseId: String(row.database_id),
    name: String(row.name),
    type: String(row.type) as ViewType,
    config: json<ViewConfig>(row.config, {}),
    position: String(row.position),
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function mapDatabase(row: Row): DbDatabase {
  return {
    pageId: String(row.page_id),
    orgId: String(row.org_id),
    inline: Number(row.inline) === 1,
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
  };
}

function internal(message: string): PagesResult<never> {
  return { ok: false, error: { kind: "internal", message } };
}

const UNIQUE_RE = /UNIQUE constraint failed|SQLITE_CONSTRAINT/i;
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

const PROPERTY_COLUMNS = "id, org_id, database_id, name, type, config, position, created_at, updated_at";
const VIEW_COLUMNS = PROPERTY_COLUMNS;

export function insertPropertyStatement(orgId: string, databaseId: string, p: NewProperty, at: string): SqlStatement {
  return {
    text: `INSERT INTO kp_db_properties (id, org_id, database_id, name, type, config, position, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
    params: [p.id, orgId, databaseId, p.name, p.type, JSON.stringify(p.config ?? {}), p.position, at],
  };
}

function insertViewStatement(orgId: string, databaseId: string, v: NewView, at: string): SqlStatement {
  return {
    text: `INSERT INTO kp_db_views (id, org_id, database_id, name, type, config, position, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
    params: [v.id, orgId, databaseId, v.name, v.type, JSON.stringify(v.config ?? {}), v.position, at],
  };
}

/** The kp_databases row and its first properties and views, for a caller's batch. */
export function createDatabaseStatements(orgId: string, pageId: string, input: { inline: boolean; properties: NewProperty[]; views: NewView[]; now: Date }): SqlStatement[] {
  const at = input.now.toISOString();
  return [
    {
      text: `INSERT INTO kp_databases (page_id, org_id, inline, created_at, updated_at) VALUES ($1, $2, $3, $4, $4)
             RETURNING page_id, org_id, inline, created_at, updated_at`,
      params: [pageId, orgId, input.inline ? 1 : 0, at],
    },
    ...input.properties.map((p) => insertPropertyStatement(orgId, pageId, p, at)),
    ...input.views.map((v) => insertViewStatement(orgId, pageId, v, at)),
  ];
}

export function createDatabasesRepository(executor: SqlExecutor): DatabasesRepository {
  async function one<T>(sql: string, params: unknown[], map: (row: Row) => T, failure: string): Promise<PagesResult<T>> {
    try {
      const result = await executor.execute<Row>(sql, params);
      const row = result.rows[0];
      if (!row) return { ok: false, error: { kind: "not_found" } };
      return { ok: true, value: map(row) };
    } catch (err) {
      if (UNIQUE_RE.test(messageOf(err))) return { ok: false, error: { kind: "conflict", entity: "name" } };
      return internal(failure);
    }
  }

  const repo: DatabasesRepository = {
    async createDatabase(orgId, pageId, input) {
      try {
        const results = await executeBatch(executor, createDatabaseStatements(orgId, pageId, input));
        const row = results[0]?.rows[0];
        if (!row) return internal("Failed to create the database");
        return { ok: true, value: mapDatabase(row) };
      } catch (err) {
        if (UNIQUE_RE.test(messageOf(err))) return { ok: false, error: { kind: "conflict", entity: "database" } };
        return internal("Failed to create the database");
      }
    },

    getDatabase(orgId, pageId) {
      return one(
        `SELECT page_id, org_id, inline, created_at, updated_at FROM kp_databases WHERE org_id = $1 AND page_id = $2`,
        [orgId, pageId],
        mapDatabase,
        "Failed to read the database",
      );
    },

    async listProperties(orgId, databaseId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT ${PROPERTY_COLUMNS} FROM kp_db_properties WHERE org_id = $1 AND database_id = $2 ORDER BY position, id`,
          [orgId, databaseId],
        );
        return { ok: true, value: result.rows.map(mapProperty) };
      } catch {
        return internal("Failed to list properties");
      }
    },

    async insertProperty(orgId, databaseId, input, now) {
      const statement = insertPropertyStatement(orgId, databaseId, input, now.toISOString());
      return one(`${statement.text} RETURNING ${PROPERTY_COLUMNS}`, statement.params ?? [], mapProperty, "Failed to add the property");
    },

    async updateProperty(orgId, databaseId, id, change, now) {
      const sets: string[] = [];
      const params: unknown[] = [orgId, databaseId, id];
      const bind = (v: unknown) => {
        params.push(v);
        return `$${params.length}`;
      };
      if (change.name !== undefined) sets.push(`name = ${bind(change.name)}`);
      if (change.config !== undefined) sets.push(`config = ${bind(JSON.stringify(change.config))}`);
      if (change.position !== undefined) sets.push(`position = ${bind(change.position)}`);
      sets.push(`updated_at = ${bind(now.toISOString())}`);
      return one(
        `UPDATE kp_db_properties SET ${sets.join(", ")} WHERE org_id = $1 AND database_id = $2 AND id = $3 RETURNING ${PROPERTY_COLUMNS}`,
        params,
        mapProperty,
        "Failed to update the property",
      );
    },

    async deleteProperty(orgId, databaseId, id) {
      try {
        const results = await executeBatch(executor, [
          { text: `DELETE FROM kp_row_values WHERE org_id = $1 AND database_id = $2 AND property_id = $3`, params: [orgId, databaseId, id] },
          { text: `DELETE FROM kp_row_people WHERE org_id = $1 AND database_id = $2 AND property_id = $3`, params: [orgId, databaseId, id] },
          {
            text: `DELETE FROM kp_db_properties WHERE org_id = $1 AND database_id = $2 AND id = $3 RETURNING id`,
            params: [orgId, databaseId, id],
          },
          { text: `DELETE FROM kp_github_links WHERE org_id = $1 AND database_id = $2 AND property_id = $3`, params: [orgId, databaseId, id] },
        ]);
        if ((results[2]?.rows.length ?? 0) === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to delete the property");
      }
    },

    async listViews(orgId, databaseId) {
      try {
        const result = await executor.execute<Row>(
          `SELECT ${VIEW_COLUMNS} FROM kp_db_views WHERE org_id = $1 AND database_id = $2 ORDER BY position, id`,
          [orgId, databaseId],
        );
        return { ok: true, value: result.rows.map(mapView) };
      } catch {
        return internal("Failed to list views");
      }
    },

    async insertView(orgId, databaseId, input, now) {
      const statement = insertViewStatement(orgId, databaseId, input, now.toISOString());
      return one(`${statement.text} RETURNING ${VIEW_COLUMNS}`, statement.params ?? [], mapView, "Failed to add the view");
    },

    async updateView(orgId, databaseId, id, change, now) {
      const sets: string[] = [];
      const params: unknown[] = [orgId, databaseId, id];
      const bind = (v: unknown) => {
        params.push(v);
        return `$${params.length}`;
      };
      if (change.name !== undefined) sets.push(`name = ${bind(change.name)}`);
      if (change.config !== undefined) sets.push(`config = ${bind(JSON.stringify(change.config))}`);
      if (change.position !== undefined) sets.push(`position = ${bind(change.position)}`);
      sets.push(`updated_at = ${bind(now.toISOString())}`);
      return one(
        `UPDATE kp_db_views SET ${sets.join(", ")} WHERE org_id = $1 AND database_id = $2 AND id = $3 RETURNING ${VIEW_COLUMNS}`,
        params,
        mapView,
        "Failed to update the view",
      );
    },

    async deleteView(orgId, databaseId, id) {
      try {
        const result = await executor.execute<Row>(
          `DELETE FROM kp_db_views WHERE org_id = $1 AND database_id = $2 AND id = $3 RETURNING id`,
          [orgId, databaseId, id],
        );
        if (result.rows.length === 0) return { ok: false, error: { kind: "not_found" } };
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to delete the view");
      }
    },

    optionRewriteStatements(orgId, databaseId, property) {
      if (property.type !== "select" && property.type !== "status" && property.type !== "multi_select") return [];
      const options = property.config.options ?? [];
      const table = JSON.stringify(
        options.map((o, i) => ({
          id: o.id,
          name: o.name.slice(0, 200),
          num: property.type === "status" ? Math.max(0, STATUS_GROUPS.indexOf(o.group ?? "To-do")) * 1000 + i : i,
        })),
      );
      const scope = "org_id = $1 AND database_id = $2 AND property_id = $3";
      const ids = "SELECT json_extract(o.value, '$.id') FROM json_each($4) o";
      const params = [orgId, databaseId, property.id, table];
      if (property.type === "multi_select") {
        return [
          {
            text: `UPDATE kp_row_values SET value = (
                     SELECT json_group_array(j.value) FROM json_each(kp_row_values.value) j WHERE j.value IN (${ids})
                   ) WHERE ${scope}`,
            params,
          },
          { text: `DELETE FROM kp_row_values WHERE ${scope} AND json_array_length(value) = 0 AND $4 IS NOT NULL`, params },
          {
            text: `UPDATE kp_row_values SET sort_num = json_array_length(value), sort_text = (
                     SELECT json_extract(o.value, '$.name') FROM json_each($4) o
                     WHERE json_extract(o.value, '$.id') = json_extract(kp_row_values.value, '$[0]')
                   ) WHERE ${scope}`,
            params,
          },
        ];
      }
      return [
        { text: `DELETE FROM kp_row_values WHERE ${scope} AND json_extract(value, '$') NOT IN (${ids})`, params },
        {
          text: `UPDATE kp_row_values SET
                   sort_text = (SELECT json_extract(o.value, '$.name') FROM json_each($4) o
                                WHERE json_extract(o.value, '$.id') = json_extract(kp_row_values.value, '$')),
                   sort_num = (SELECT json_extract(o.value, '$.num') FROM json_each($4) o
                               WHERE json_extract(o.value, '$.id') = json_extract(kp_row_values.value, '$'))
                 WHERE ${scope}`,
          params,
        },
      ];
    },

    valueStatements(orgId, databaseId, pageId, writes, github) {
      const statements: SqlStatement[] = [];
      for (const write of writes) {
        const propertyId = write.property.id;
        if (write.property.type === "url") statements.push(githubStatement(orgId, databaseId, pageId, propertyId, write.value, github));
        statements.push({
          text: `DELETE FROM kp_row_people WHERE page_id = $1 AND property_id = $2 AND org_id = $3`,
          params: [pageId, propertyId, orgId],
        });
        if (write.value === null) {
          statements.push({
            text: `DELETE FROM kp_row_values WHERE page_id = $1 AND property_id = $2 AND org_id = $3`,
            params: [pageId, propertyId, orgId],
          });
          continue;
        }
        const typed = typedColumns(write.property.type, write.property.config, write.value);
        statements.push({
          text: `INSERT INTO kp_row_values (org_id, database_id, page_id, property_id, value, sort_text, sort_num)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)
                 ON CONFLICT (page_id, property_id) DO UPDATE SET
                   value = excluded.value, sort_text = excluded.sort_text, sort_num = excluded.sort_num`,
          params: [orgId, databaseId, pageId, propertyId, typed.value, typed.sortText, typed.sortNum],
        });
        if (typed.people.length > 0) {
          statements.push({
            text: `INSERT OR IGNORE INTO kp_row_people (org_id, user_id, page_id, property_id, database_id)
                   SELECT $1, value, $2, $3, $4 FROM json_each($5)`,
            params: [orgId, pageId, propertyId, databaseId, JSON.stringify(typed.people)],
          });
        }
      }
      return statements;
    },

    async writeValues(orgId, databaseId, pageId, writes, github) {
      if (writes.length === 0) return { ok: true, value: undefined };
      try {
        await executeBatch(executor, repo.valueStatements(orgId, databaseId, pageId, writes, github));
        return { ok: true, value: undefined };
      } catch {
        return internal("Failed to write values");
      }
    },

    async readValues(orgId, pageIds) {
      try {
        const rows = await selectWhereIn<Row>(
          executor,
          pageIds,
          (placeholders) =>
            `SELECT page_id, property_id, value FROM kp_row_values WHERE org_id = $1 AND page_id IN (${placeholders})`,
          [orgId],
        );
        const out = new Map<string, Map<string, PropertyValue>>();
        for (const row of rows) {
          const page = String(row.page_id);
          const values = out.get(page) ?? new Map<string, PropertyValue>();
          values.set(String(row.property_id), json<PropertyValue>(row.value, null));
          out.set(page, values);
        }
        return { ok: true, value: out };
      } catch {
        return internal("Failed to read values");
      }
    },
  };
  return repo;
}
