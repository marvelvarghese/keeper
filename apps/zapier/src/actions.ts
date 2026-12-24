// The two actions, and the lists a step picks from. An action that got no
// answer is sent again under the same id or key, so that it is not done twice.

import { KeeperProblem, ask, call, dataOf, inWorkspace, pageLink, problemOf, type CallOptions, type HttpResponse, type Keeper, type Workspace } from "./client.js";
import { getDatabase, readable, rowOf } from "./fields.js";

const TRIES = 4;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const wait = (keeper: Keeper, attempt: number) => (keeper.wait ?? pause)(250 * 2 ** attempt);

/** A clash with no reason that would last: two rows added at the same moment, or a page whose text could not be written, which leaves its id taken. */
function isClash(response: HttpResponse): boolean {
  if (response.status !== 409) return false;
  try {
    return !(JSON.parse(response.text) as { error?: { details?: { reason?: unknown } } }).error?.details?.reason;
  } catch {
    return false;
  }
}

/** Sends a write until it is answered. `options` makes the request of each go: after a clash a new key or id, since the old one keeps that answer. */
async function write(keeper: Keeper, path: string, options: (clashesBefore: number) => CallOptions): Promise<HttpResponse> {
  let clashes = 0;
  for (let attempt = 0; ; attempt++) {
    const last = attempt === TRIES - 1;
    try {
      const response = await ask(keeper, "POST", path, options(clashes));
      if (response.status >= 500) throw problemOf(response);
      if (!isClash(response) || last) return response;
      clashes++;
    } catch (err) {
      if (last || !(err instanceof KeeperProblem)) throw err;
    }
    await wait(keeper, attempt);
  }
}

export interface MadePage {
  id: string;
  title: string;
  link: string;
  created_at: string;
}

interface PublicPage {
  id: string;
  title: string;
  createdAt: string;
}

/** "Create page". Without a parent it is a page of the workspace's own. */
export async function createPage(keeper: Keeper, workspace: Workspace, input: { title: string; markdown?: string; parentId?: string }): Promise<MadePage> {
  const ids = Array.from({ length: TRIES }, () => `pg_${crypto.randomUUID().replace(/-/g, "")}`);
  const body = { title: input.title, parentId: input.parentId || null, ...(input.markdown?.trim() ? { content: { markdown: input.markdown } } : {}) };
  const { page } = dataOf<{ page: PublicPage }>(await write(keeper, inWorkspace(workspace, "/pages"), (clashes) => ({ body: { ...body, id: ids[clashes] } })));
  return { id: page.id, title: page.title, link: pageLink(keeper, workspace, page.id), created_at: page.createdAt };
}

/** "Add row". `fields` are by the keys of `inputFields`. */
export async function addRow(keeper: Keeper, workspace: Workspace, databaseId: string, fields: Readonly<Record<string, unknown>>): Promise<MadePage & Record<string, unknown>> {
  const database = await getDatabase(keeper, workspace, databaseId);
  const body = rowOf(database, fields);
  const key = crypto.randomUUID();
  const path = inWorkspace(workspace, `/databases/${encodeURIComponent(databaseId)}/rows`);
  const { page } = dataOf<{ page: PublicPage }>(await write(keeper, path, (clashes) => ({ body, idempotencyKey: `${key}-${clashes}` })));
  return { ...readable(database, body.values), id: page.id, title: page.title, link: pageLink(keeper, workspace, page.id), created_at: page.createdAt };
}

export interface Choice {
  id: string;
  title: string;
}

/** The teamspaces the key may see, for "Meeting notes ready". */
export async function listTeamspaces(keeper: Keeper, workspace: Workspace): Promise<Choice[]> {
  const { teamspaces } = await call<{ teamspaces: Array<{ id: string; name: string; archivedAt: string | null }> }>(keeper, "GET", inWorkspace(workspace, "/teamspaces"));
  return teamspaces.filter((t) => t.archivedAt === null).map((t) => ({ id: t.id, title: t.name }));
}

/** How much of the API's list is read for one page of choices, and how many choices are enough. */
const PLACES_READS_MAX = 5;
const PLACES_ENOUGH = 20;

/**
 * The databases, or pages, the key may open, last edited first. The API lists
 * both together, so this reads on until it has some to show. `next` asks for more.
 */
export async function listPlaces(keeper: Keeper, workspace: Workspace, kind: "database" | "page", cursor: string | null = null): Promise<{ choices: Choice[]; next: string | null }> {
  const choices: Choice[] = [];
  let next = cursor;
  for (let i = 0; i < PLACES_READS_MAX && choices.length < PLACES_ENOUGH; i++) {
    const response = await ask(keeper, "GET", inWorkspace(workspace, `/pages?all=1&limit=100${next ? `&cursor=${encodeURIComponent(next)}` : ""}`));
    const { pages } = dataOf<{ pages: Array<{ id: string; title: string; kind: string }> }>(response);
    choices.push(...pages.filter((p) => p.kind === kind).map((p) => ({ id: p.id, title: p.title.trim() || "Untitled" })));
    next = (JSON.parse(response.text) as { meta?: { cursor?: string | null } }).meta?.cursor ?? null;
    if (!next) break;
  }
  return { choices, next };
}
