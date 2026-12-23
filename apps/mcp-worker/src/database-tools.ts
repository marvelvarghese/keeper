// KD-12: the database tools (keeper-databases design §5). get_database and
// query_database for every connection; create_row, update_row and
// add_property for write connections only. Values and filters by property
// and option name; unknown options refused. Names, titles and values come
// back inside a <keeper-database> envelope: people wrote them.

import type { AutomationTrigger } from "@saas/contracts/automations";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
  AggregateRequest,
  AggregateResponse,
  CreateRelationConfig,
  PropertyConfig,
  PublicDatabase,
  PublicRow,
  QueryDatabaseRequest,
  SelectOption,
} from "@saas/contracts/databases";
import type { FindKnownResponse } from "@saas/contracts/knowledge";
import type { Env } from "./env.js";
import { DATABASE_UNTRUSTED_CONTENT_NOTICE, formatUntrustedEnvelope, sanitizeSingleLine } from "./envelope.js";
import { runIdempotentWrite } from "./idempotency.js";
import { parseSafeMarkdown } from "./markdown-guard.js";
import type { PagesClient } from "./pages-client.js";
import { TOOL_INPUT_SCHEMAS, type ToolResult } from "./tools.js";
import {
  ValueError,
  cell,
  propertyByKey,
  resolveFilter,
  resolveSorts,
  resolveValues,
  showValue,
} from "./database-values.js";

interface Helpers {
  okText: (text: string) => ToolResult;
  formatError: (err: unknown) => ToolResult;
}

/**
 * A status option's group from its name: "Done", "Complete", "Closed" and the
 * like finish; "In progress", "Doing", "Review" are under way; the rest are to do.
 */
export function statusGroupOf(name: string): "To-do" | "In progress" | "Complete" {
  const v = name.toLowerCase();
  if (/\b(done|complete|completed|finished|closed|shipped|resolved|cancel+ed)\b/.test(v)) return "Complete";
  if (/\b(in progress|doing|started|review|reviewing|blocked|active|wip)\b/.test(v)) return "In progress";
  return "To-do";
}

/** query_database answers at most this many rows a call. */
const QUERY_LIMIT = 50;

function describeDatabase(database: PublicDatabase, url: string, rowCount: number | undefined): string {
  const lines = [
    `# ${sanitizeSingleLine(database.title || "Untitled")}`,
    `Database ID: ${database.id}`,
    `URL: ${url}`,
    ...(rowCount !== undefined ? [`Rows: ${rowCount}`] : []),
    "",
    "## Properties",
    "- Name (the row's title)",
    ...database.properties.map((p) => {
      const options = p.config.options?.length
        ? `: ${p.config.options.map((o) => (p.type === "status" ? `${sanitizeSingleLine(o.name)} [${o.group}]` : sanitizeSingleLine(o.name))).join(" | ")}`
        : "";
      return `- ${sanitizeSingleLine(p.name)} (${p.type}, ${p.id})${options}${describeComputed(database, p)}`;
    }),
    "",
    "## Views",
    ...database.views.map((v) => `- ${sanitizeSingleLine(v.name)} (${v.type}, ${v.id})`),
    // KU-4: so an agent knows what its writes set off.
    ...(database.automations?.length
      ? ["", "## Automations", ...database.automations.map((a) => `- ${sanitizeSingleLine(a.name)} (${a.enabled ? "on" : "off"}): runs when ${a.triggers.map((t) => describeTrigger(database, t)).join(" or ")}`)]
      : []),
  ];
  return lines.join("\n");
}

function describeTrigger(database: PublicDatabase, t: AutomationTrigger): string {
  if (t.type === "row.created") return "a row is added";
  const p = database.properties.find((x) => x.id === t.propertyId);
  const name = sanitizeSingleLine(p?.name ?? "a deleted property");
  if (t.to === undefined) return `${name} changes`;
  if (t.to === null) return `${name} is cleared`;
  const word = (v: unknown) => sanitizeSingleLine(p?.config.options?.find((o) => o.id === v)?.name ?? (typeof v === "object" ? JSON.stringify(v) : String(v)));
  return `${name} becomes ${Array.isArray(t.to) ? t.to.map(word).join(", ") : word(t.to)}`;
}

/** KA-4: what a relation links to, what a rollup calculates, a formula's source and result. */
function describeComputed(database: PublicDatabase, p: PublicDatabase["properties"][number]): string {
  const c = p.config;
  const nameOf = (id: string | undefined) => (id === "title" ? "title" : sanitizeSingleLine(database.properties.find((x) => x.id === id)?.name ?? id ?? ""));
  if (p.type === "relation") return `: links to database ${c.targetDatabaseId ?? "?"}${c.reversePropertyId ? " (two-way)" : ""}${c.limit === "one" ? ", one row" : ""}`;
  if (p.type === "rollup") return `: ${c.fn ?? "count"} of ${c.targetPropertyId ?? "?"} through ${nameOf(c.relationPropertyId)} → ${c.resultType ?? "?"}`;
  if (p.type === "formula") return `: ${sanitizeSingleLine(c.source ?? "")} → ${c.resultType ?? "?"}${c.volatile ? " (uses now(); not stored or filterable)" : ""}`;
  return "";
}

function rowsTable(database: PublicDatabase, rows: readonly PublicRow[]): string {
  const props = database.properties;
  const head = `| Row ID | Name | ${props.map((p) => cell(p.name)).join(" | ")} |`;
  const rule = `|---|---|${props.map(() => "---").join("|")}|`;
  const body = rows.map(
    (r) => `| ${r.id} | ${cell(r.title || "Untitled")} | ${props.map((p) => cell(showValue(p, r.values[p.id]))).join(" | ")} |`,
  );
  return [head, rule, ...body].join("\n");
}

export function registerDatabaseReadTools(server: McpServer, client: PagesClient, { okText, formatError }: Helpers): void {
  server.tool(
    "get_database",
    `A database's schema: its properties with their types and options, its views, and how many rows it has. Use the names with query_database, create_row and update_row. ${DATABASE_UNTRUSTED_CONTENT_NOTICE}`,
    TOOL_INPUT_SCHEMAS.get_database,
    async ({ databaseId }) => {
      try {
        const { database } = await client.getDatabase(databaseId);
        const [count, url] = await Promise.all([
          client.queryDatabase(databaseId, { limit: 1, count: true }).then((r) => r.total).catch(() => undefined),
          client.pageUrl(databaseId),
        ]);
        return okText(formatUntrustedEnvelope("keeper-database", { id: database.id }, describeDatabase(database, url, count)));
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "query_database",
    `A database's rows as a Markdown table with row ids, filtered and sorted (or by a view's saved filter and sorts), ${QUERY_LIMIT} at a time. ${DATABASE_UNTRUSTED_CONTENT_NOTICE}`,
    TOOL_INPUT_SCHEMAS.query_database,
    async ({ databaseId, viewId, filter, sorts, cursor }) => {
      try {
        const { database } = await client.getDatabase(databaseId);
        const request: QueryDatabaseRequest = { limit: QUERY_LIMIT, count: !cursor };
        if (viewId) request.viewId = viewId;
        else {
          if (filter && Object.keys(filter).length > 0) request.filter = resolveFilter(database, filter);
          if (sorts?.length) request.sorts = resolveSorts(database, sorts);
        }
        if (cursor) request.cursor = cursor;
        const res = await client.queryDatabase(databaseId, request);
        const url = await client.pageUrl(databaseId);
        const parts = [
          `Database: ${sanitizeSingleLine(database.title || "Untitled")} (${database.id})`,
          `URL: ${url}`,
          ...(res.total !== undefined ? [`Matching rows: ${res.total}`] : []),
          "",
          res.rows.length ? rowsTable(database, res.rows) : "No rows match.",
        ];
        if (res.nextCursor) parts.push("", `More rows: call query_database again with cursor "${res.nextCursor}" and the same filter.`);
        return okText(formatUntrustedEnvelope("keeper-database", { id: database.id }, parts.join("\n")));
      } catch (err) {
        return formatError(err);
      }
    },
  );

  for (const [tool, role, what] of [
    ["find_person", "people", "A person the member knows, by name or email address"],
    ["find_company", "companies", "A company the member knows, by name or web domain"],
  ] as const) {
    server.tool(
      tool,
      `${what}: what is noted about them, and the meetings and pages they are linked to, newest first. Looks in the member's own list and their teamspaces'. ${DATABASE_UNTRUSTED_CONTENT_NOTICE}`,
      TOOL_INPUT_SCHEMAS[tool],
      async ({ name }) => {
        try {
          const { matches } = await client.findKnown(role, name);
          if (matches.length === 0) return okText(`No ${role === "people" ? "person" : "company"} found by that name.`);
          return okText(formatUntrustedEnvelope("keeper-database", { id: role }, matches.map(describeKnown).join("\n\n")));
        } catch (err) {
          return formatError(err);
        }
      },
    );
  }

  server.tool(
    "aggregate_database",
    `Counts or sums a database's rows, grouped by one property ("how many tasks are open per assignee?"), computed by the server over every row. ${DATABASE_UNTRUSTED_CONTENT_NOTICE}`,
    TOOL_INPUT_SCHEMAS.aggregate_database,
    async ({ databaseId, groupBy, calculate, of, dateUnit, filter }) => {
      try {
        const { database } = await client.getDatabase(databaseId);
        const fn = calculate ?? "count";
        const request: AggregateRequest = { aggregate: { fn } };
        const group = groupBy ? resolveGroupField(database, groupBy) : null;
        if (group) request.groupByPropertyId = group.id;
        if (fn !== "count") {
          if (!of) throw new ValueError(`${fn} needs "of": the number property to calculate.`);
          request.aggregate.propertyId = propertyByKey(database, of).id;
        }
        if (dateUnit) request.dateUnit = dateUnit;
        if (filter && Object.keys(filter).length > 0) request.filter = resolveFilter(database, filter);
        const res = await client.aggregateDatabase(databaseId, request);
        const valueName = fn === "count" ? "count" : `${fn} of ${sanitizeSingleLine(propertyByKey(database, of!).name)}`;
        const text = [`Database: ${sanitizeSingleLine(database.title || "Untitled")} (${database.id})`, "", aggregateTable(res, group?.name ?? null, valueName)].join("\n");
        return okText(formatUntrustedEnvelope("keeper-database", { id: database.id }, text));
      } catch (err) {
        return formatError(err);
      }
    },
  );
}

/** KE-8: one person or company, with the ids get_page and update_row take. */
function describeKnown(m: FindKnownResponse["matches"][number]): string {
  return [
    `# ${sanitizeSingleLine(m.title || "Untitled")}`,
    `Row ID: ${m.pageId} (in ${sanitizeSingleLine(m.databaseTitle || "Untitled")}, ${m.databaseId})`,
    ...m.values.map((v) => `- ${sanitizeSingleLine(v.name)}: ${sanitizeSingleLine(v.text)}`),
    ...(m.linked.length > 0 ? ["Linked:", ...m.linked.map((l) => `- ${l.at.slice(0, 10)} ${l.kind}: ${sanitizeSingleLine(l.title || "Untitled")} (${l.pageId})`)] : []),
  ].join("\n");
}

/** A group-by field: a property by name or id, or one of the row's own fields. */
function resolveGroupField(database: PublicDatabase, key: string): { id: string; name: string } {
  const own: Record<string, string> = { title: "title", name: "title", created_time: "created_time", "created time": "created_time", created_by: "created_by", "created by": "created_by" };
  const k = key.trim().toLowerCase();
  if (own[k] && !database.properties.some((p) => p.name.toLowerCase() === k)) return { id: own[k]!, name: k === "name" ? "Name" : key };
  const p = propertyByKey(database, key);
  return { id: p.id, name: p.name };
}

/** KA-4: aggregate_database's answer as a table. */
function aggregateTable(res: AggregateResponse, groupName: string | null, valueName: string): string {
  const lines: string[] = [];
  if (groupName !== null) {
    lines.push(`| ${cell(groupName)} | ${cell(valueName)} | Rows |`, "|---|---|---|");
    for (const g of res.groups) lines.push(`| ${cell(g.label || "(empty)")} | ${g.value ?? ""} | ${g.count} |`);
    if (res.truncated) lines.push("", "More groups exist than are shown (50 at most).");
    lines.push("");
  }
  lines.push(`Total ${valueName}: ${res.total ?? ""} over ${res.rowCount} rows.`);
  return lines.join("\n");
}

export function registerDatabaseWriteTools(server: McpServer, client: PagesClient, env: Env, { okText, formatError }: Helpers): void {
  const conn = client.connection;

  server.tool(
    "create_row",
    "Add a row to a database, with values by property name and an optional Markdown body. Options must already exist; dates are ISO (YYYY-MM-DD).",
    TOOL_INPUT_SCHEMAS.create_row,
    async ({ databaseId, title, values, body, idempotencyKey }) => {
      try {
        const text = await runIdempotentWrite(env, conn.id, "create_row", idempotencyKey, { databaseId, title, values, body }, async () => {
          const { database } = await client.getDatabase(databaseId);
          const resolved = values ? resolveValues(database, values) : {};
          // Parse the body first, so a bad one never leaves a row behind.
          const blocks = body && body.trim() ? parseSafeMarkdown(body) : [];
          const created = await client.createRow(databaseId, { title, values: resolved });
          const rowId = created.page.id;
          const url = await client.pageUrl(rowId);
          // The row exists now: a body that fails is said, not thrown, so a
          // retry with this key does not make a second row.
          let bodyNote: string[] = [];
          if (blocks.length > 0) {
            try {
              await client.appendBlocks(rowId, blocks);
            } catch {
              bodyNote = ["The row was made but its body was not written; add it with append_blocks on the row id."];
            }
          }
          return [`Created row ${rowId} in ${database.id}.`, `Row ID: ${rowId}`, `URL: ${url}`, ...bodyNote].join("\n");
        });
        return okText(text);
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "update_row",
    "Set a row's values by property name (null clears one). Options must already exist; dates are ISO (YYYY-MM-DD).",
    TOOL_INPUT_SCHEMAS.update_row,
    async ({ rowId, values, idempotencyKey }) => {
      try {
        const text = await runIdempotentWrite(env, conn.id, "update_row", idempotencyKey, { rowId, values }, async () => {
          const page = await client.getPage(rowId);
          const databaseId = page.page.databaseId;
          if (page.page.kind !== "row" || !databaseId) throw new ValueError(`${rowId} is not a database row.`);
          const { database } = await client.getDatabase(databaseId);
          const resolved = resolveValues(database, values);
          if (Object.keys(resolved).length === 0) throw new ValueError("Give at least one value to set.");
          await client.updateValues(rowId, resolved);
          const url = await client.pageUrl(rowId);
          return [`Updated row ${rowId}.`, `Row ID: ${rowId}`, `URL: ${url}`].join("\n");
        });
        return okText(text);
      } catch (err) {
        return formatError(err);
      }
    },
  );

  server.tool(
    "add_property",
    "Add a property to a database, with its options for a select, multi-select or status. A status option's group follows its name: Done/Complete/Closed finish, In progress/Doing/Review are under way, the rest are to do.",
    TOOL_INPUT_SCHEMAS.add_property,
    async ({ databaseId, name, type, options, relatedDatabaseId, twoWay, relation, rollupOf, calculate, formula, idempotencyKey }) => {
      try {
        const input = { databaseId, name, type, options, relatedDatabaseId, twoWay, relation, rollupOf, calculate, formula };
        const text = await runIdempotentWrite(env, conn.id, "add_property", idempotencyKey, input, async () => {
          const takesOptions = type === "select" || type === "multi_select" || type === "status";
          if (options?.length && !takesOptions) throw new ValueError(`A ${type} property has no options.`);
          let config: PropertyConfig | CreateRelationConfig | undefined = options?.length
            ? {
                options: options.map(
                  (o) =>
                    ({ name: o, color: "default", ...(type === "status" ? { group: statusGroupOf(o) } : {}) }) as unknown as SelectOption,
                ),
              }
            : undefined;
          // KA-4: the three that need a config.
          if (type === "relation") {
            if (!relatedDatabaseId) throw new ValueError('A relation needs "relatedDatabaseId": the database it links to.');
            config = { targetDatabaseId: relatedDatabaseId, twoWay: twoWay === true };
          } else if (type === "rollup") {
            if (!relation || !rollupOf || !calculate) throw new ValueError('A rollup needs "relation", "rollupOf" and "calculate".');
            const { database } = await client.getDatabase(databaseId);
            const rel = propertyByKey(database, relation);
            if (rel.type !== "relation") throw new ValueError(`${sanitizeSingleLine(rel.name)} is not a relation.`);
            let target = "title";
            if (rollupOf.trim().toLowerCase() !== "title") {
              const { database: related } = await client.getDatabase(rel.config.targetDatabaseId ?? "");
              target = propertyByKey(related, rollupOf).id;
            }
            config = { relationPropertyId: rel.id, targetPropertyId: target, fn: calculate };
          } else if (type === "formula") {
            if (!formula) throw new ValueError('A formula needs "formula": its source.');
            config = { source: formula };
          }
          const { property, reverseProperty } = await client.createProperty(databaseId, { name, type, ...(config ? { config } : {}) });
          return [
            `Added the property ${sanitizeSingleLine(property.name)} (${property.type}).`,
            `Property ID: ${property.id}`,
            `Database ID: ${databaseId}`,
            ...(reverseProperty ? [`Also on the related database: ${sanitizeSingleLine(reverseProperty.name)} (${reverseProperty.id}).`] : []),
            ...(property.config.resultType ? [`Result: ${property.config.resultType}${property.config.volatile ? ", uses now(): shown, not stored" : ""}.`] : []),
          ].join("\n");
        });
        return okText(text);
      } catch (err) {
        return formatError(err);
      }
    },
  );
}
