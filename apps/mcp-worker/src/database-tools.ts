// KD-12: the database tools (keeper-databases design §5). get_database and
// query_database for every connection; create_row, update_row and
// add_property for write connections only. Values and filters by property
// and option name; unknown options refused. Names, titles and values come
// back inside a <keeper-database> envelope: people wrote them.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PublicDatabase, PublicRow, QueryDatabaseRequest, SelectOption } from "@saas/contracts/databases";
import type { Env } from "./env.js";
import { DATABASE_UNTRUSTED_CONTENT_NOTICE, formatUntrustedEnvelope, sanitizeSingleLine } from "./envelope.js";
import { runIdempotentWrite } from "./idempotency.js";
import { parseSafeMarkdown } from "./markdown-guard.js";
import type { PagesClient } from "./pages-client.js";
import { TOOL_INPUT_SCHEMAS, type ToolResult } from "./tools.js";
import {
  ValueError,
  cell,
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
      return `- ${sanitizeSingleLine(p.name)} (${p.type}, ${p.id})${options}`;
    }),
    "",
    "## Views",
    ...database.views.map((v) => `- ${sanitizeSingleLine(v.name)} (${v.type}, ${v.id})`),
  ];
  return lines.join("\n");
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
    async ({ databaseId, name, type, options, idempotencyKey }) => {
      try {
        const text = await runIdempotentWrite(env, conn.id, "add_property", idempotencyKey, { databaseId, name, type, options }, async () => {
          const takesOptions = type === "select" || type === "multi_select" || type === "status";
          if (options?.length && !takesOptions) throw new ValueError(`A ${type} property has no options.`);
          const config = options?.length
            ? {
                options: options.map(
                  (o) =>
                    ({ name: o, color: "default", ...(type === "status" ? { group: statusGroupOf(o) } : {}) }) as unknown as SelectOption,
                ),
              }
            : undefined;
          const { property } = await client.createProperty(databaseId, { name, type, ...(config ? { config } : {}) });
          return [`Added the property ${sanitizeSingleLine(property.name)} (${property.type}).`, `Property ID: ${property.id}`, `Database ID: ${databaseId}`].join("\n");
        });
        return okText(text);
      } catch (err) {
        return formatError(err);
      }
    },
  );
}
