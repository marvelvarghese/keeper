// KH-4: POST /row-changes — several rows of one database changed together, for
// the chat: what it proposed, once the member applies it, and Undo. From
// meetings-worker only; the edge has no such route. Decided as the member's
// own edit would be: edit on the database, and on each row that is there.
//
// An update is one batch. Its first statements abort it unless every value it
// replaces is still the one the member was shown, so a change made meanwhile
// is never written over. Rows are added and put in the trash a few at a time, by
// the handlers the app's own requests go to (one after another, ten took 16 s
// on stage); both can be sent again and do what is left. All is checked before the first of them is written.

import { COMPUTED_PROPERTY_TYPES, type PropertyValue } from "@saas/contracts/databases";
import { isClientPageId, PAGE_JSON_BODY_MAX_BYTES, ROW_CHANGES_MAX, type PageOutsiders, type RowChangesResponse } from "@saas/contracts/pages";
import { executeBatch, type SqlStatement } from "@saas/db/d1";
import { createDatabasesRepository, type ValueWrite } from "@saas/db/databases";
import type { Uuid } from "@saas/db/ids";
import { createSharingRepository, type Page, type PagesRepository } from "@saas/db/pages";
import { atLeast, resolveAccess } from "../access.js";
import { effectiveActorId } from "../agent-scope.js";
import { denied, shareBindings } from "../authz.js";
import { matchAutomations, runsQueued } from "../automations/match.js";
import { recomputeAfter, recomputeStatements, type Overlay } from "../databases/compute.js";
import { githubModeFor, githubQueued } from "../github/links.js";
import { successResponse, validationError } from "../http.js";
import { pagePublicId, parsePagePublicId, propertyPublicId } from "../ids.js";
import { keyAfter } from "../positions.js";
import { handleCreateRow, readValues, requireDatabaseAccess } from "./databases.js";
import { handleDeletePage } from "./pages.js";
import { roomSaved } from "../room-broadcast.js";
import { untouched } from "./untouched.js";
import { appendRowUpdated, changedValues, readJsonBody, unavailable, type RouteContext } from "./shared.js";

const BODY_MAX_BYTES = 524_288;
const CALLER = "keeper-chat";
const ADD_ATTEMPTS = 5;
/** Rows written at once: a Worker may have six connections open. */
const AT_ONCE = 5;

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
  const { databaseId: databasePublic, check, add, update, remove, openTo: shownTo, undo } = read.value;
  const databaseId = typeof databasePublic === "string" ? parsePagePublicId(databasePublic) : null;
  const items = readItems(add ?? update ?? remove);
  if (!databaseId || !items || [add, update, remove].filter((v) => v !== undefined).length !== 1) {
    return validationError(requestId, { body: [`Must be 1 to ${ROW_CHANGES_MAX} rows of a database to add, update or remove`] });
  }
  const ids = [...items.keys()];

  return requireDatabaseAccess(ctx, databaseId, "write", async ({ bindings, repo, executor, page }) => {
    const openTo = await createSharingRepository(executor).outsiders(orgId, databaseId);
    const answer = (outcome: RowChangesResponse["outcome"], rows: RowChangesResponse["rows"] = []) =>
      successResponse({ outcome, title: page.title, rows, openTo } satisfies RowChangesResponse, requestId);
    // It was opened to people outside since the member was shown who reads it.
    const was = (shownTo ?? {}) as Partial<PageOutsiders>;
    const opened = check !== true && undo !== true && ((openTo.public && was.public !== true) || (openTo.guests && was.guests !== true));
    const each: RouteContext = { ...ctx, env: shareBindings(ctx.env, bindings) };
    const dbs = createDatabasesRepository(executor);
    const properties = await dbs.listProperties(orgId, databaseId);
    if (!properties.ok) return unavailable(requestId);

    const found = await pagesOf(repo, orgId, ids);
    if (!found) return unavailable(requestId);
    // A row of another database, or no row: as one that is not there.
    if ([...found.values()].some((row) => row.kind !== "row" || row.databaseId !== databaseId)) return denied(requestId);
    const shown = (row: Page, was: Record<string, unknown> = {}) => ({ id: pagePublicId(row.id), title: row.title, was });

    // The values are read before anything is written.
    const writes = new Map<Uuid, ValueWrite[]>();
    for (const [id, item] of items) {
      const values = readValues(update !== undefined ? item.to : item.values, properties.value, requestId);
      if (values instanceof Response) return values;
      if (values.links.length > 0) return validationError(requestId, { values: ["Relations are not written here"] });
      if (update !== undefined && values.writes.length === 0) return validationError(requestId, { to: ["Must have a value"] });
      if (update === undefined && typeof item.title !== "string") return validationError(requestId, { title: ["Must be text"] });
      writes.set(id, values.writes);
    }

    if (add !== undefined) {
      if (![...items.values()].every((item) => isClientPageId(item.id))) return validationError(requestId, { add: ["Each row needs an id made from a version 4 UUID"] });
      // What adding one row takes, so that none is refused after another was added.
      if ([...items.values()].some((item) => new TextEncoder().encode(bodyOf(item)).byteLength > PAGE_JSON_BODY_MAX_BYTES)) return validationError(requestId, { add: ["A row is too long"] });
      if (check === true) return answer("checked");
      if (opened) return answer("changed");
      const last = await repo.lastChildPosition(orgId, databaseId);
      if (!last.ok) return unavailable(requestId);
      let position = last.value;
      // Not one that is there already, by this same request: in the trash too, where the member put it since.
      const left = [...items].filter(([id]) => !found.has(id)).map(([id, item]) => ({ id, item, position: (position = keyAfter(position)) }));
      const refused = await aFewAtOnce(left, (row) => addRow(each, repo, databaseId, row.id, bodyOf(row.item), row.position));
      if (refused) return refused;
      const made = await pagesOf(repo, orgId, ids);
      return made ? answer("done", ids.flatMap((id) => (made.has(id) ? [shown(made.get(id)!)] : []))) : unavailable(requestId);
    }

    if (remove !== undefined) {
      // One deleted for good meanwhile, or in the trash, is gone already.
      const live = ids.filter((id) => found.get(id)?.trashedAt === null);
      const levels = await resolveAccess(bindings, actor, orgId, live, requestId);
      if (!live.every((id) => atLeast(levels.get(id) ?? "none", "edit"))) return denied(requestId);
      if (!(await Promise.all(live.map((id) => roomSaved(ctx, pagePublicId(id))))).every(Boolean)) return unavailable(requestId);
      const [values, now] = [await dbs.readValues(orgId, live), await pagesOf(repo, orgId, live)];
      if (!values.ok || !now) return unavailable(requestId);
      const asAdded = await Promise.all(live.map(async (id) => {
        const given = new Map(writes.get(id)!.map((w) => [w.property.id, w.value]));
        return (
          now.has(id) &&
          // Its first document is all it ever had.
          (await untouched(repo, executor, orgId, now.get(id)!, { title: String(items.get(id)!.title), seq: 1 })) &&
          properties.value.every((p) => COMPUTED_PROPERTY_TYPES.has(p.type) || p.type === "formula" || p.type === "rollup" || same(values.value.get(id)?.get(p.id) || null, given.get(p.id) || null))
        );
      }));
      if (!asAdded.every(Boolean)) return answer("changed", live.map((row) => shown(found.get(row)!)));
      if (check === true) return answer("checked");
      const refused = await aFewAtOnce(live, async (id) => {
        const gone = await handleDeletePage({ ...each, request: new Request("https://pages.internal/", { method: "DELETE" }) }, id);
        return gone.ok ? null : gone;
      });
      return refused ?? answer("done");
    }

    // Rows that are there: each may be closed to the member by itself.
    const levels = await resolveAccess(bindings, actor, orgId, ids, requestId);
    if (!ids.every((id) => found.has(id) && atLeast(levels.get(id) ?? "none", "edit"))) return denied(requestId);

    if (ids.some((id) => found.get(id)!.trashedAt !== null)) return denied(requestId);
    const stored = await dbs.readValues(orgId, ids);
    if (!stored.ok) return unavailable(requestId);
    const now = (id: Uuid, write: ValueWrite): PropertyValue => stored.value.get(id)?.get(write.property.id) ?? null;
    const rows = ids.map((id) => shown(found.get(id)!, Object.fromEntries(writes.get(id)!.map((w) => [propertyPublicId(w.property.id), now(id, w)]))));
    if (check === true) return answer("checked", rows);
    const all = ids.flatMap((id) => writes.get(id)!.map((write) => ({ id, write })));
    // Written already: by this request the first time it was sent, or by someone else.
    if (all.every(({ id, write }) => same(now(id, write), write.value))) return answer("already", rows);
    if (opened) return answer("changed", rows);
    const given = (id: Uuid, write: ValueWrite): unknown => (items.get(id)!.was as Record<string, unknown> | undefined)?.[propertyPublicId(write.property.id)] ?? null;
    if (!all.every(({ id, write }) => same(now(id, write), given(id, write)))) return answer("changed", rows);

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
        ...ids.map((id) => unchanged(orgId, databaseId, id, writes.get(id)!.map((w) => [w.property.id, given(id, w)]), at, by)),
        ...statements,
        ...computed,
        // KU-4: last, so their conditions read the values above.
        ...runs,
      ]);
    } catch {
      const [after, values] = [await pagesOf(repo, orgId, ids), await dbs.readValues(orgId, ids)];
      if (!after || !values.ok) return unavailable(requestId);
      const moved = all.some(({ id, write }) => !same(values.value.get(id)?.get(write.property.id), given(id, write)));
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

const bodyOf = (item: Item): string => JSON.stringify({ title: item.title, values: item.values });

/** Runs `write` for each, a few at once, and starts no more once one is refused. The first refusal, or null. */
async function aFewAtOnce<T>(items: readonly T[], write: (item: T) => Promise<Response | null>): Promise<Response | null> {
  let refused: Response | null = null;
  const queue = [...items];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (queue.length > 0 && !refused) refused = (await write(queue.shift()!)) ?? refused;
    }),
  );
  return refused;
}

/** The refusal, or null once the row is there. */
async function addRow(ctx: RouteContext, repo: PagesRepository, databaseId: Uuid, id: Uuid, body: string, position: string): Promise<Response | null> {
  let refused: Response = unavailable(ctx.requestId);
  for (let attempt = 0; attempt < ADD_ATTEMPTS; attempt += 1) {
    const request = new Request("https://pages.internal/", { method: "POST", headers: { "content-type": "application/json" }, body });
    // The place worked out for it; when someone took that meanwhile, the next free one.
    refused = await handleCreateRow({ ...ctx, request, rowId: id, ...(attempt === 0 ? { rowPosition: position } : {}) }, databaseId);
    // 409: another row took its place in the list, or this one is there by now.
    if (refused.ok || (await repo.getPage(ctx.orgId, id)).ok) return null;
    if (refused.status !== 409) return refused;
  }
  // Its place was taken each time: worth asking again, so not a refusal for good.
  return unavailable(ctx.requestId);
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
