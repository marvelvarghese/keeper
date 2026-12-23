// KH-4: POST /row-changes — several rows of one database changed together, for
// the chat: what it proposed, once the member applies it, and Undo. From
// meetings-worker only; the edge has no such route. Decided as the member's
// own edit would be: edit on the database, and on each row that is there.
//
// An update is one batch. Its first statements abort it unless every value it
// replaces is still the one the member was shown, so a change made meanwhile
// is never written over. Rows are added and put in the trash one at a time, by
// the handlers the app's own requests go to; both can be sent again and do
// what is left.

import type { PropertyValue } from "@saas/contracts/databases";
import { isClientPageId, ROW_CHANGES_MAX, type RowChangesResponse } from "@saas/contracts/pages";
import { executeBatch, type SqlStatement } from "@saas/db/d1";
import { createDatabasesRepository, type ValueWrite } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import type { Page, PagesRepository } from "@saas/db/pages";
import { atLeast, resolveAccess } from "../access.js";
import { effectiveActorId } from "../agent-scope.js";
import { denied, shareBindings } from "../authz.js";
import { matchAutomations, runsQueued } from "../automations/match.js";
import { recomputeAfter, recomputeStatements, type Overlay } from "../databases/compute.js";
import { githubModeFor, githubQueued } from "../github/links.js";
import { successResponse, validationError } from "../http.js";
import { pagePublicId, parsePagePublicId, propertyPublicId } from "../ids.js";
import { handleCreateRow, readValues, requireDatabaseAccess } from "./databases.js";
import { handleDeletePage } from "./pages.js";
import { appendRowUpdated, changedValues, readJsonBody, unavailable, type RouteContext } from "./shared.js";

const BODY_MAX_BYTES = 524_288;
const CALLER = "keeper-chat";
const ADD_ATTEMPTS = 3;

type Item = Record<string, unknown>;

/** The rows asked for, by UUID, in order; null when that is not what the list is. */
function readItems(raw: unknown): Map<Uuid, Item> | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > ROW_CHANGES_MAX) return null;
  const items = new Map<Uuid, Item>();
  for (const item of raw as Array<Item | null>) {
    const id = typeof item?.id === "string" ? parsePagePublicId(item.id) : null;
    if (!id || items.has(id)) return null;
    items.set(id, item!);
  }
  return items;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export async function handleRowChanges(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor, request } = ctx;
  if (actor.via !== CALLER || actor.subjectType !== "user") return denied(requestId);
  const read = await readJsonBody(request, BODY_MAX_BYTES);
  if (!read.ok) return validationError(requestId, { body: ["Must be a JSON object"] });
  const { databaseId: databasePublic, check, add, update, remove } = read.value;
  const databaseId = typeof databasePublic === "string" ? parsePagePublicId(databasePublic) : null;
  const items = readItems(add ?? update ?? remove);
  if (!databaseId || !items || [add, update, remove].filter((v) => v !== undefined).length !== 1) {
    return validationError(requestId, { body: [`Must be 1 to ${ROW_CHANGES_MAX} rows of a database to add, update or remove`] });
  }
  const ids = [...items.keys()];

  return requireDatabaseAccess(ctx, databaseId, "write", async ({ bindings, repo, executor, page }) => {
    const answer = (outcome: RowChangesResponse["outcome"], rows: RowChangesResponse["rows"] = []) =>
      successResponse({ outcome, title: page.title, rows } satisfies RowChangesResponse, requestId);
    const each: RouteContext = { ...ctx, env: shareBindings(ctx.env, bindings) };
    const dbs = createDatabasesRepository(executor);
    const properties = await dbs.listProperties(orgId, databaseId);
    if (!properties.ok) return unavailable(requestId);

    const found = await pagesOf(repo, orgId, ids);
    if (!found) return unavailable(requestId);
    // A row of another database, or no row: as one that is not there.
    if ([...found.values()].some((row) => row.kind !== "row" || row.databaseId !== databaseId)) return denied(requestId);
    const shown = (row: Page, was: Record<string, unknown> = {}) => ({ id: pagePublicId(row.id), title: row.title, updatedAt: row.updatedAt.toISOString(), was });

    // The values to write are read before anything is written.
    const writes = new Map<Uuid, ValueWrite[]>();
    if (remove === undefined) {
      for (const [id, item] of items) {
        const values = readValues(add !== undefined ? item.values : item.to, properties.value, requestId);
        if (values instanceof Response) return values;
        if (values.links.length > 0) return validationError(requestId, { values: ["Relations are not written here"] });
        if (update !== undefined && values.writes.length === 0) return validationError(requestId, { to: ["Must have a value"] });
        writes.set(id, values.writes);
      }
    }

    if (add !== undefined) {
      if (![...items.values()].every((item) => isClientPageId(item.id) && typeof item.title === "string")) {
        return validationError(requestId, { add: ["Each row needs an id made from a version 4 UUID, and a title"] });
      }
      if (check === true) return answer("checked");
      for (const [id, item] of items) {
        // There already, by this same request: in the trash too, where the member put it since.
        if (found.has(id)) continue;
        const refused = await addRow(each, repo, databaseId, id, { title: item.title, values: item.values });
        if (refused) return refused;
      }
      const made = await pagesOf(repo, orgId, ids);
      return made ? answer("done", ids.flatMap((id) => (made.has(id) ? [shown(made.get(id)!)] : []))) : unavailable(requestId);
    }

    // Rows that are there: each may be closed to the member by itself.
    const levels = await resolveAccess(bindings, actor, orgId, ids, requestId);
    if (!ids.every((id) => found.has(id) && atLeast(levels.get(id) ?? "none", "edit"))) return denied(requestId);

    if (remove !== undefined) {
      const live = ids.filter((id) => found.get(id)!.trashedAt === null);
      if (live.some((id) => found.get(id)!.updatedAt.toISOString() !== items.get(id)!.updatedAt)) return answer("changed", ids.map((id) => shown(found.get(id)!)));
      if (check === true) return answer("checked");
      for (const id of live) {
        const gone = await handleDeletePage({ ...each, request: new Request("https://pages.internal/", { method: "DELETE" }) }, id);
        if (!gone.ok) return gone;
      }
      return answer("done");
    }

    if (ids.some((id) => found.get(id)!.trashedAt !== null)) return denied(requestId);
    const stored = await dbs.readValues(orgId, ids);
    if (!stored.ok) return unavailable(requestId);
    const now = (id: Uuid, write: ValueWrite): PropertyValue => stored.value.get(id)?.get(write.property.id) ?? null;
    const rows = ids.map((id) => shown(found.get(id)!, Object.fromEntries(writes.get(id)!.map((w) => [propertyPublicId(w.property.id), now(id, w)]))));
    if (check === true) return answer("checked", rows);
    const all = ids.flatMap((id) => writes.get(id)!.map((write) => ({ id, write })));
    // Written already, by this request the first time it was sent.
    if (all.every(({ id, write }) => same(now(id, write), write.value))) return answer("done", rows);
    const was = (id: Uuid, write: ValueWrite): unknown => (items.get(id)!.was as Record<string, unknown> | undefined)?.[propertyPublicId(write.property.id)] ?? null;
    if (!all.every(({ id, write }) => same(now(id, write), was(id, write)))) return answer("changed", rows);

    const at = new Date().toISOString();
    const by = effectiveActorId(actor);
    const statements: SqlStatement[] = [];
    const runs: SqlStatement[] = [];
    const changes = new Map(ids.map((id) => [id, changedValues(stored.value.get(id), writes.get(id)!)]));
    const overlay: Overlay = new Map(ids.map((id) => [id, new Map(writes.get(id)!.map((w) => [w.property.id, w.value]))]));
    const github: Array<Awaited<ReturnType<typeof githubModeFor>>> = [];
    try {
      const computed = await recomputeStatements(executor, orgId, [{ databaseId, rowIds: ids }], { overlay, fanout: false }).catch(() => []);
      for (const id of ids) {
        const mode = await githubModeFor(each, bindings, writes.get(id)!);
        github.push(mode);
        statements.push(...dbs.valueStatements(orgId, databaseId, id, writes.get(id)!, mode));
        runs.push(...(await matchAutomations(executor, each, { databaseId, rowId: id, created: false, changes: changes.get(id)! }, properties.value)));
      }
      await executeBatch(executor, [
        // First of all: each row's time is NULL, which stops the batch, when the row or a value is no longer as shown.
        ...ids.map((id) => unchanged(orgId, databaseId, id, writes.get(id)!.map((w) => [w.property.id, was(id, w)]), at, by)),
        ...statements,
        ...computed,
        // KU-4: last, so their conditions read the values above.
        ...runs,
      ]);
    } catch {
      const [after, values] = [await pagesOf(repo, orgId, ids), await dbs.readValues(orgId, ids)];
      if (!after || !values.ok) return unavailable(requestId);
      const moved = all.some(({ id, write }) => !same(values.value.get(id)?.get(write.property.id), was(id, write)));
      if (!moved) return unavailable(requestId);
      return answer("changed", ids.map((id) => shown(after.get(id) ?? found.get(id)!, Object.fromEntries(writes.get(id)!.map((w) => [propertyPublicId(w.property.id), values.value.get(id)?.get(w.property.id) ?? null])))));
    }
    runsQueued(each, runs);
    for (const mode of github) githubQueued(each, mode);
    await recomputeAfter(executor, orgId, [{ databaseId, rowIds: ids }]);
    for (const id of ids) await appendRowUpdated(executor, each, found.get(id)!, changes.get(id)!);
    return answer("done", rows);
  });
}

/** The pages there are of these; null when they could not be read. */
async function pagesOf(repo: PagesRepository, orgId: Uuid, ids: readonly Uuid[]): Promise<Map<Uuid, Page> | null> {
  const out = new Map<Uuid, Page>();
  for (const id of ids) {
    const page = await repo.getPage(orgId, id);
    if (page.ok) out.set(id, page.value);
    else if (page.error.kind !== "not_found") return null;
  }
  return out;
}

/** The refusal, or null once the row is there. */
async function addRow(ctx: RouteContext, repo: PagesRepository, databaseId: Uuid, id: Uuid, body: unknown): Promise<Response | null> {
  let refused: Response = unavailable(ctx.requestId);
  for (let attempt = 0; attempt < ADD_ATTEMPTS; attempt += 1) {
    const request = new Request("https://pages.internal/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    refused = await handleCreateRow({ ...ctx, request, rowId: id }, databaseId);
    // 409: another row took its place in the list, or this one is there by now.
    if (refused.ok || (await repo.getPage(ctx.orgId, id)).ok) return null;
    if (refused.status !== 409) return refused;
  }
  return refused;
}

/** Stamps the row while it is live and holds exactly these values; aborts the batch when it does not. */
function unchanged(orgId: Uuid, databaseId: Uuid, id: Uuid, was: Array<[string, unknown]>, at: string, by: string): SqlStatement {
  return {
    text: `UPDATE kp_pages SET updated_by = $5, updated_at = CASE
             WHEN trashed_at IS NULL AND database_id = $3 AND NOT EXISTS (
               SELECT 1 FROM json_each($6) w
                 LEFT JOIN kp_row_values v ON v.org_id = $1 AND v.page_id = $2 AND v.property_id = json_extract(w.value, '$.id')
                WHERE json(v.value) IS NOT json_extract(w.value, '$.was'))
             THEN $4 ELSE NULL END
           WHERE org_id = $1 AND id = $2`,
    // The value as its own JSON text; SQL's NULL for none.
    params: [orgId, id, databaseId, at, by, JSON.stringify(was.map(([property, value]) => ({ id: property, was: value === null ? null : JSON.stringify(value) })))],
  };
}
