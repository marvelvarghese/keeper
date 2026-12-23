// keeper-knowledge KE-8 (design §7): `GET /knowledge/find?role=people&q=…`, a
// person or company by name, address or domain, with what is known and the
// pages it is linked to. It is how an agent asks who someone is.
//
// It looks in the member's own database and in those of the teamspaces they
// can open, and each row, value and page is checked for the caller as any read
// is. So a connection confined to one page and what is under it finds someone
// only when that tree holds them, and nothing says that there are others.

import type { FindKnownResponse, LinkedKind } from "@saas/contracts/knowledge";
import { COMPUTED_PROPERTY_TYPES } from "@saas/contracts/databases";
import { createDatabasesRepository, fills, relations } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { filterReadable } from "../access.js";
import { isPageAllowedForAgent } from "../agent-scope.js";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { successResponse, validationError } from "../http.js";
import { pagePublicId } from "../ids.js";
import { readUsers } from "../inbox-email.js";
import { cellText } from "../knowledge/values.js";
import { relationOf } from "./relations.js";
import { unavailable, withDatabase, type RouteContext } from "./shared.js";

export const FIND_MAX = 5;
const LINKS_MAX = 10;
const RELATED_MAX = 10;

export async function handleFindKnown(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const params = new URL(ctx.request.url).searchParams;
  const role = params.get("role");
  const q = (params.get("q") ?? "").trim();
  const fields: Record<string, string[]> = {};
  if (role !== "people" && role !== "companies") fields.role = ["Must be people or companies"];
  if (q === "" || q.length > 200) fields.q = ["Must be 1 to 200 characters"];
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (actor.subjectType !== "user" || !(await isAllowed(bindings, actor, orgId, "page.read", requestId))) return denied(requestId);

  return withDatabase(bindings.db, requestId, async (repo, executor) => {
    const open = async <T>(items: readonly T[], idOf: (item: T) => string): Promise<T[]> => {
      const readable = await filterReadable(bindings, actor, orgId, items, idOf, requestId);
      if (!actor.agent?.rootPageId) return readable;
      const inTree = await Promise.all(readable.map((item) => isPageAllowedForAgent(repo, orgId, actor, idOf(item) as Uuid)));
      return readable.filter((_, i) => inTree[i]);
    };
    const databases = await open(await fills.roleDatabases(executor, orgId, role as "people" | "companies", actor.subjectId), (d) => d.id);
    const found = databases.length === 0 ? [] : await fills.findRows(executor, orgId, databases.map((d) => ({ databaseId: d.id, keyColumn: d.key })), q, FIND_MAX * 4);
    const rows = (await open(found, (r) => r.id)).slice(0, FIND_MAX);

    const db = createDatabasesRepository(executor);
    const values = await db.readValues(orgId, rows.map((r) => r.id));
    if (!values.ok) return unavailable(requestId);
    const matches: FindKnownResponse["matches"] = [];
    for (const row of rows) {
      const properties = await db.listProperties(orgId, row.databaseId);
      if (!properties.ok) return unavailable(requestId);
      const mine = values.value.get(row.id) ?? new Map();
      const people = [...new Set(properties.value.flatMap((p) => (p.type === "person" ? ((mine.get(p.id) as string[] | null) ?? []) : [])))];
      const names = new Map([...((await readUsers(ctx.env, people, requestId)) ?? [])].map(([id, u]) => [id, u.name]));
      const shown: Array<{ name: string; text: string }> = [];
      for (const p of properties.value) {
        if (COMPUTED_PROPERTY_TYPES.has(p.type)) continue;
        const relation = relationOf(p);
        let text: string | null;
        if (relation) {
          const links = await open(await relations.listLinks(executor, orgId, relation.relation, relation.side, row.id, RELATED_MAX, 0), (l) => l.id);
          const titles = await Promise.all(links.map(async (l) => repo.getPage(orgId, l.id as Uuid)));
          text = titles.flatMap((t) => (t.ok && !t.value.trashedAt ? [t.value.title || "Untitled"] : [])).join(", ") || null;
        } else text = p.type === "rollup" || p.type === "formula" ? null : cellText(p, mine.get(p.id), names);
        if (text !== null) shown.push({ name: p.name, text });
      }
      const links = (await open(await fills.linkedPages(executor, orgId, row.id, LINKS_MAX * 3), (l) => l.page.id)).slice(0, LINKS_MAX);
      matches.push({
        pageId: pagePublicId(row.id),
        title: row.title,
        databaseId: pagePublicId(row.databaseId),
        databaseTitle: databases.find((d) => d.id === row.databaseId)?.title ?? "",
        values: shown,
        linked: links.map((l) => ({ pageId: pagePublicId(l.page.id), title: l.page.title, kind: l.kind as LinkedKind, at: l.at })),
      });
    }
    return successResponse({ matches } satisfies FindKnownResponse, requestId);
  });
}
