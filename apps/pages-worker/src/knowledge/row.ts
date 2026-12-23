// keeper-knowledge KE-7: a person or company, with the database it is in and
// the values it has, for sharing and merging.

import type { PropertyValue } from "@saas/contracts/databases";
import type { KnowledgeRole } from "@saas/contracts/knowledge";
import type { SqlExecutor } from "@saas/db/d1";
import { createDatabasesRepository, fills, type DbProperty } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import type { Page, PagesRepository } from "@saas/db/pages";
import { domainOf } from "./attendees.js";
import { FillLater, domainForms } from "./fill.js";
import { plainKey } from "./removed.js";

export interface KnownRow {
  page: Page;
  databaseId: Uuid;
  role: Extract<KnowledgeRole, "people" | "companies">;
  owners: string[];
  properties: DbProperty[];
  values: Map<string, PropertyValue>;
  /** The column that tells rows apart, and what it says here as a meeting would have it. */
  keyColumn: DbProperty | null;
  key: string | null;
}

/** Null when the page is not a live row of someone's People or Companies. */
export async function knownRow(executor: SqlExecutor, repo: PagesRepository, orgId: Uuid, rowId: Uuid): Promise<KnownRow | null> {
  const page = await repo.getPage(orgId, rowId);
  if (!page.ok && page.error.kind !== "not_found") throw new FillLater();
  if (!page.ok || page.value.kind !== "row" || !page.value.databaseId || page.value.trashedAt) return null;
  const databaseId = page.value.databaseId as Uuid;
  const about = await fills.peopleOrCompanies(executor, orgId, databaseId);
  if (!about) return null;
  const databases = createDatabasesRepository(executor);
  const [properties, values] = await Promise.all([databases.listProperties(orgId, databaseId), databases.readValues(orgId, [rowId])]);
  if (!properties.ok || !values.ok) throw new FillLater();
  const mine = values.value.get(rowId) ?? new Map<string, PropertyValue>();
  const keyColumn = properties.value.find((p) => p.id === about.key) ?? null;
  const typed = keyColumn ? mine.get(keyColumn.id) : null;
  // A text column may say `Ada <ada@acme.example>`.
  const said = typeof typed === "string" ? plainKey(about.role === "people" ? (/<([^<>\s]+@[^<>\s]+)>/.exec(typed)?.[1] ?? typed) : typed) : "";
  const key = said && (about.role === "companies" || domainOf(said)) ? said : null;
  return { page: page.value, databaseId, role: about.role, owners: about.owners, properties: properties.value, values: mine, keyColumn, key };
}

/** What may be in a key column for the same address or domain. */
export const keyForms = (role: KnownRow["role"], key: string): string[] => (role === "people" ? [key] : domainForms(key));

/** The other live rows of its database with the same address or domain. */
export async function sameKey(executor: SqlExecutor, orgId: Uuid, row: KnownRow): Promise<Uuid[]> {
  if (!row.key || !row.keyColumn) return [];
  const found = await fills.rowsByText(executor, orgId, row.databaseId, row.keyColumn.id, keyForms(row.role, row.key));
  return found.filter((r) => !r.trashed && r.id !== row.page.id).map((r) => r.id as Uuid);
}
