import { cell, propertyByKey, resolveFilter, resolveSorts, showValue, ValueError } from "@saas/contracts/database-values";
import { RELATION_LIMITS, type PropertyValue, type PublicDatabase, type PublicRow, type QueryDatabaseRequest, type QueryDatabaseResponse } from "@saas/contracts/databases";
import { createSqlExecutor } from "@saas/db/d1";
import { createChatRepository, createMeetingSearch } from "@saas/db/meetings";
import { parsePagePublicId } from "../ids.js";
import { getDatabase, queryDatabase as query, readableDatabases } from "../pages-client.js";
import { asData, line, pagesFailure, plain, refused, RESULT_MAX, type Tool } from "./tool.js";

const PAGE_ID_RE = /^pg_[0-9a-f]{32}$/;
/** Rows one call reads. */
export const QUERY_ROWS = 50;
const CELL_MAX = 300;
/** With `full`: fewer rows, their values whole while a row fits RESULT_MAX. */
const FULL_ROWS = 5;
/** What pages-worker's query takes (src/databases/query.ts there). */
const OPS =
  'A condition is {"property","op","value"}, e.g. {"and":[{"property":"Status","op":"group_is","value":"To-do"},{"property":"Due","op":"before","value":"2026-12-31"}]}. Ops: text equals, contains, does_not_contain, starts_with; number = != > < >= <=; select and status is, is_not, is_any_of, and status also group_is To-do, In progress or Complete; multi_select and person contains, contains_any; date on, before, after, within {"start","end"}; checkbox is; relation contains, does_not_contain, contains_any; any is_empty, is_not_empty.';

export const listDatabases: Tool = {
  requests: 1,
  definition: {
    name: "list_databases",
    description:
      "The databases (tables of tasks, companies, projects and the like) the member can open, with their properties and options. With `query`, those whose title or properties have one of its words. Use it to find which database to query.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string", description: "One or two words, such as tasks" } },
      additionalProperties: false,
    },
  },
  label: () => "Looking through databases",
  async run(ctx, input) {
    const words = typeof input.query === "string" ? input.query.trim().slice(0, 200) : "";
    const found = await readableDatabases(
      ctx.pages,
      ctx.orgPublicId,
      { ...(words ? { query: words } : {}), ...(ctx.scope.kind === "teamspace" ? { teamspaceId: ctx.scope.teamspaceId } : {}) },
      ctx.actor,
      ctx.requestId,
    );
    if (!found.ok) return pagesFailure(found, "workspace");
    const { databases, more } = found.value;
    if (databases.length === 0) return { ok: true, content: words ? "None found by that name or with such a property. Without `query`, the last edited are listed." : "There are none." };
    const rows = databases.map((db) => {
      const n = ctx.sources.add({ kind: "database", pageId: db.id, title: db.title });
      const properties = db.properties.map((p) => `${line(p.name, 80)} (${p.type}${p.options ? `: ${p.options.map((o) => line(o, 60)).join(" | ")}` : ""})`);
      return `[${n}] ${line(db.title || "Untitled")} — ${db.id}\n    ${["Name (title)", ...properties].join("; ").slice(0, 1_500)}`;
    });
    return { ok: true, content: asData({ kind: "databases" }, rows.join("\n")) + (more ? "\nThere are more: give a query to narrow them." : "") };
  },
};

export const queryDatabase: Tool = {
  // The schema, to read names by, and the rows.
  requests: 2,
  definition: {
    name: "query_database",
    description: `A database's rows as a table, ${QUERY_ROWS} at a time, filtered and sorted. Each row has a number to cite. Filters name properties and options as the member does. ${OPS} A person is filtered by member id (usr_…), a relation by row id. "Name" is the row's title. A long value is cut and ends in …: ask again with full, its property in properties and a filter for the row, to read it whole.`,
    input_schema: {
      type: "object",
      properties: {
        database_id: { type: "string" },
        filter: { type: "object", description: "{and: […]} or {or: […]} of conditions, or one condition" },
        sorts: {
          type: "array",
          items: { type: "object", properties: { property: { type: "string" }, direction: { type: "string", enum: ["asc", "desc"] } }, required: ["property"] },
        },
        properties: { type: "array", items: { type: "string" }, description: "Only these properties are shown, by name; all of them when left out" },
        full: { type: "boolean", description: `Values whole, ${FULL_ROWS} rows at a time` },
        cursor: { type: "string", description: "From the last call, for the next rows, with the same filter and sorts" },
      },
      required: ["database_id"],
      additionalProperties: false,
    },
  },
  label: () => "Reading a database",
  async run(ctx, input) {
    const id = input.database_id;
    if (typeof id !== "string" || !PAGE_ID_RE.test(id)) return refused("database_id must be an id like pg_…");
    const shape = await getDatabase(ctx.pages, ctx.orgPublicId, id, ctx.actor, ctx.requestId);
    if (!shape.ok) return pagesFailure(shape, "database");
    const { database } = shape.value;
    const full = input.full === true;
    const request: QueryDatabaseRequest = { limit: full ? FULL_ROWS : QUERY_ROWS, count: input.cursor === undefined };
    let columns = database.properties;
    try {
      if (input.properties !== undefined) {
        const keys = input.properties;
        if (!Array.isArray(keys) || !keys.every((k) => typeof k === "string")) return refused("properties must be a list of names");
        // The row's title is always there.
        const chosen = new Set((keys as string[]).filter((k) => !isTitle(database, k)).map((k) => propertyByKey(database, k)));
        if (keys.length > 0) columns = database.properties.filter((p) => chosen.has(p));
      }
      if (input.filter && Object.keys(input.filter as object).length > 0) request.filter = resolveFilter(database, input.filter);
      if (input.sorts !== undefined) {
        const sorts = input.sorts as Array<{ property: string; direction?: "asc" | "desc" }>;
        if (!Array.isArray(sorts) || !sorts.every((s) => s && typeof s === "object" && typeof s.property === "string")) return refused('sorts must be a list of {"property","direction"}');
        if (sorts.length > 0) request.sorts = resolveSorts(database, sorts);
      }
    } catch (err) {
      // Its own words name properties and options, which people wrote.
      if (err instanceof ValueError) return refused(asData({ kind: "error" }, plain(err.message)));
      throw err;
    }
    if (typeof input.cursor === "string") request.cursor = input.cursor;
    const found = await query(ctx.pages, ctx.orgPublicId, id, request, ctx.actor, ctx.requestId);
    if (!found.ok) {
      return found.status === 422 ? refused(`The filter, sort or cursor is not one this database takes. ${OPS}`) : pagesFailure(found, "database");
    }
    const label = `Reading ${database.title ? `“${database.title.slice(0, 80)}”` : "a database"}`;
    const n = ctx.sources.add({ kind: "database", pageId: database.id, title: database.title });
    const { total, rows, nextCursor } = found.value;
    const trashed = await createMeetingSearch(createSqlExecutor(ctx.db)).isTrashed(ctx.orgId, parsePagePublicId(id)!);
    if (trashed.ok && trashed.value) return { ok: true, label, content: `Cite as [${n}].\nThis database is in the trash: its rows are not read.` };
    const head = `Cite the database as [${n}], a row by its own number.${total !== undefined ? ` ${total} rows match.` : ""}`;
    if (rows.length === 0) return { ok: true, label, content: `${head}\nNo rows.` };
    const names = await peopleIn(ctx, database, found.value);
    const show = (text: string, max = CELL_MAX): string => cell(line(text, max));
    const table = [`| ${["", "Row id", "Name", ...columns.map((p) => show(p.name))].join(" | ")} |`, `|${"---|".repeat(columns.length + 3)}`];
    let size = 0;
    let shown = 0;
    let shortened = false;
    for (const row of rows) {
      const whole = full ? RESULT_MAX : CELL_MAX;
      const values = [show(row.title || "Untitled", whole), ...columns.map((p) => show(valueText(p, row, names, found.value), whole))];
      const max = full ? shareOf(values, RESULT_MAX) : RESULT_MAX;
      const fitted = values.map((value) => {
        if (value.length <= max) return value;
        shortened = true;
        return `${value.slice(0, max)}…`;
      });
      const text = [row.id, ...fitted].join(" | ");
      size += text.length;
      if (size > RESULT_MAX && shown > 0) break;
      table.push(`| [${ctx.sources.add({ kind: "row", pageId: row.id, title: row.title })}] | ${text} |`);
      shown += 1;
    }
    // Which ones is seen in the table: a property's name is not for outside the tags.
    const short = shortened ? "\nThese values are too long together: those that end in … are cut. Ask for one property alone in properties to read it whole." : "";
    const cut = shown < rows.length ? `\nOnly the first ${shown} of these rows fit: filter for fewer.` : "";
    const more = nextCursor && !cut ? `\nMore rows: the same call with cursor "${nextCursor}".` : "";
    return { ok: true, label, content: `${head}\n${asData({ database: database.id, title: database.title || "Untitled" }, table.join("\n"))}${short}${cut}${more}` };
  },
};

/** The most characters each value may have so that together they have no more than `room`: short ones leave theirs to the long. */
function shareOf(values: readonly string[], room: number): number {
  const lengths = values.map((v) => v.length).sort((a, b) => a - b);
  let left = room;
  for (const [i, length] of lengths.entries()) {
    const share = Math.floor(left / (lengths.length - i));
    if (length > share) return share;
    left -= length;
  }
  return room;
}

/** The row's title, which is always there, unless a property has that name. */
function isTitle(database: PublicDatabase, key: string): boolean {
  const name = key.trim().toLowerCase();
  return (name === "name" || name === "title") && !database.properties.some((p) => p.name.toLowerCase() === name);
}

type Property = PublicDatabase["properties"][number];
const PEOPLE = new Set(["person", "created_by"]);

function valueText(property: Property, row: PublicRow, names: ReadonlyMap<string, string>, found: QueryDatabaseResponse): string {
  const value = row.values[property.id];
  if (PEOPLE.has(property.type)) return ids(value).map((id) => (names.has(id) ? `${names.get(id)} (${id})` : id)).join(", ");
  if (property.type === "relation") {
    // A cell holds the first links only, less those the member cannot open: both are said. What else is missing of the first is in the trash.
    const shown = ids(value);
    const { total = shown.length, hidden = 0 } = row.relations?.[property.id] ?? {};
    // None at all: they could not be read just now, or are all in the trash.
    if (total > 0 && shown.length + hidden === 0) return `${total} linked, not shown`;
    const more = total - RELATION_LIMITS.shownPerCell;
    return [...shown.map((id) => found.related?.[id]?.title || id), ...(hidden > 0 ? [`${hidden} without access`] : []), ...(more > 0 ? [`and ${more} more`] : [])].join(", ");
  }
  return showValue(property, value);
}

const ids = (value: PropertyValue | undefined): string[] => (Array.isArray(value) ? value : typeof value === "string" ? [value] : []);

/** The people the rows name, by the name others see. */
async function peopleIn(ctx: Parameters<Tool["run"]>[0], database: PublicDatabase, found: QueryDatabaseResponse): Promise<ReadonlyMap<string, string>> {
  const properties = database.properties.filter((p) => PEOPLE.has(p.type));
  const people = found.rows.flatMap((row) => properties.flatMap((p) => ids(row.values[p.id])));
  const executor = createSqlExecutor(ctx.db);
  const names = await createChatRepository(executor).memberNames(ctx.orgId, people);
  return names.ok ? names.value : new Map();
}
