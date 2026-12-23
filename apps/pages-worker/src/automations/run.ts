// keeper-automation KU-4 (design §4.3): running queued automation runs. The
// workspace's scheduler calls `runDueAutomations` on its alarm.
//
// An action is an ordinary request made in-process: the row routes' own
// handlers, with the automation's author as the actor, so what an automation
// may do is what its author may do at that moment, checked by the same code.
// `origin: "automation"` on that request is what stops it from setting off
// another automation.
//
// A run that fails is tried again from the action that failed. Each action is
// made to be safe to repeat: a row it adds has an id derived from the run, an
// inbox item and an email are keyed by the run, an event by its id.

import { TRIGGER_ACTOR_TOKEN, AUTOMATION_LIMITS, type AutomationAction, type AutomationDisabledReason } from "@saas/contracts/automations";
import { TITLE_KEY, resolveActionValues, type ActionValue } from "@saas/contracts/actions";
import type { PropertyValue } from "@saas/contracts/databases";
import type { KeeperEventType } from "@saas/contracts/keeper-events";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import {
  createAutomationsRepository,
  createDatabasesRepository,
  createSlackRepository,
  FAILURES_TO_DISABLE,
  relations,
  RUN_RETRY_MINUTES,
  type Automation,
  type AutomationRun,
  type AutomationsRepository,
  type DbProperty,
} from "@saas/db/databases";
import { createEventsRepository } from "@saas/db/events";
import type { Uuid } from "@saas/db/ids";
import { createPagesRepository, type Page } from "@saas/db/pages";
import { buildIdempotencyKey, enqueueNotification } from "@saas/notifications-client";
import { AccessUnavailableError, accessTo, atLeast, filterReadable } from "../access.js";
import type { ActorContext, PageRouteEnv } from "../authz.js";
import type { Env } from "../env.js";
import { handleCreateRow, handleUpdateValues } from "../handlers/databases.js";
import { handleUpdatePage } from "../handlers/pages.js";
import { otherDatabase, relationOf } from "../handlers/relations.js";
import { isHiddenFromWorkspace, type RouteContext } from "../handlers/shared.js";
import { orgPublicId, pagePublicId, parsePagePublicId, propertyPublicId } from "../ids.js";
import { INTERNAL_CALLER, emailSnippet, readUsers, workspaceSlugAs } from "../inbox-email.js";
import { appendSlackEvent } from "../slack/events.js";
import { sendToSlack } from "../slack/send.js";
import { isUnnamed, UNNAMED } from "../unnamed-events.js";
import { appendAutomationEvent } from "./events.js";
import { metered, type Meter } from "./meter.js";
import { fillMessage, peopleIn, valueText } from "./message.js";
import { GITHUB_STATE_PROPERTY } from "@saas/contracts/github";
import { GITHUB_ACTOR } from "./match.js";

/** At most this many runs per alarm, and fewer when they use up its calls (meter.ts); the next alarm takes the rest at once. */
export const RUNS_PER_ALARM = 25;

export interface RunSummary {
  ran: number;
  next: string | null;
}

/** An action that did not work, in words for the run log. */
class ActionFailed extends Error {
  constructor(
    message: string,
    /** Trying again will not help. */
    readonly final = false,
  ) {
    super(message);
  }
}

/** The run stops here and is not tried again. */
class Skip extends Error {}

/** Not now: this alarm has made the calls it may, or Slack's turn is some way off. The run goes on from here, `afterMs` from now. */
class Pause extends Error {
  constructor(readonly afterMs = 0) {
    super("paused");
  }
}

/** The automation's actions were changed while the run did the old ones. */
class Changed extends Error {}

/** A person as they would be signed in, with the email they have now; null when that could not be asked. */
export async function personAs(env: Env, id: string, requestId: string): Promise<ActorContext | null> {
  const known = await readUsers(env, [id], requestId);
  if (!known) return null;
  const email = known.get(id)?.email;
  return { subjectId: id, subjectType: "user", ...(email ? { email } : {}) };
}

/**
 * The automation's author as they would be signed in: a person with the email
 * they have now, since a page may be shared with that. Null for a key that is
 * revoked or has expired: nothing else stops one that nobody presents.
 */
async function authorOf(env: Env, repo: AutomationsRepository, automation: Automation, requestId: string): Promise<ActorContext | null> {
  const id = automation.author;
  if (id.startsWith("usr_")) {
    const person = await personAs(env, id, requestId);
    if (!person) throw new ActionFailed("Keeper could not check who it runs as");
    return person;
  }
  const hex = /^sp_([0-9a-f]{32})$/.exec(id)?.[1];
  if (!hex) return null;
  const uuid = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  return (await repo.keyWorks(automation.orgId, uuid, new Date().toISOString())) ? { subjectId: id, subjectType: "service_principal" } : null;
}

interface Watched {
  bindings: PageRouteEnv;
  failed: () => boolean;
}

/**
 * The bindings, watched: a failed call to membership or policy reads as "no
 * access", and an automation must not be turned off because a sibling worker
 * was restarting.
 */
export function watched(env: Env): Watched | null {
  if (!env.PLATFORM_DB || !env.MEMBERSHIP_WORKER || !env.POLICY_WORKER) return null;
  let failed = false;
  const watch = (inner: Fetcher): Fetcher =>
    ({
      fetch: async (input: RequestInfo, init?: RequestInit) => {
        try {
          const res = await inner.fetch(input, init);
          if (!res.ok) failed = true;
          return res;
        } catch (err) {
          failed = true;
          throw err;
        }
      },
    }) as unknown as Fetcher;
  return { bindings: { db: env.PLATFORM_DB, membership: watch(env.MEMBERSHIP_WORKER), policy: watch(env.POLICY_WORKER) }, failed: () => failed };
}

/** A UUID that is the same every time for the same words. */
export async function stableUuid(words: string): Promise<Uuid> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(words)));
  digest[6] = (digest[6]! & 0x0f) | 0x40;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const hex = [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as Uuid;
}

interface Running {
  env: Env;
  access: Watched;
  meter: Meter;
  repo: AutomationsRepository;
  executor: SqlExecutor;
  automation: Automation;
  run: AutomationRun;
  row: Page;
  properties: DbProperty[];
  author: ActorContext;
  requestId: string;
  now: Date;
}

function contextFor(r: Running, method: string, body: unknown): RouteContext {
  return {
    request: new Request("https://pages.internal/automation", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    env: r.env,
    requestId: r.requestId,
    actor: r.author,
    orgId: r.automation.orgId as Uuid,
    origin: "automation",
  };
}

async function must(what: string, response: Response): Promise<void> {
  if (response.ok) return;
  let message = "";
  try {
    message = ((await response.json()) as { error?: { message?: string } }).error?.message ?? "";
  } catch {
    // Only the status is known.
  }
  if (response.status === 404) throw new ActionFailed(`${what}: the author can't edit it, or it is gone`);
  throw new ActionFailed(`${what}: ${message || `error ${response.status}`}`);
}

/** Values with every token filled in: the title apart, since it is the page's. */
function valuesFor(r: Running, values: Record<string, ActionValue>): { title: string | undefined; values: Record<string, PropertyValue> } {
  const by = r.run.snapshot.actor;
  // Only a person fits a person property: a form, a key or an agent sets none.
  const person = by.startsWith("usr_") ? [by] : [];
  const filled: Record<string, ActionValue> = {};
  for (const [key, v] of Object.entries(values)) {
    if ((v as unknown) === TRIGGER_ACTOR_TOKEN) filled[key] = person.length > 0 ? person : null;
    else if (Array.isArray(v)) filled[key] = (v as string[]).flatMap((x) => (x === TRIGGER_ACTOR_TOKEN ? person : [x])) as ActionValue;
    else filled[key] = v;
  }
  const { [TITLE_KEY]: title, ...rest } = resolveActionValues(filled, { now: r.now, userId: r.author.subjectId });
  return { title: title === undefined ? undefined : title === null ? "" : String(title), values: rest };
}

async function setValues(r: Running, rowId: Uuid, raw: Record<string, ActionValue>): Promise<void> {
  const { title, values } = valuesFor(r, raw);
  if (Object.keys(values).length > 0) await must("Set values", await handleUpdateValues(contextFor(r, "PATCH", values), rowId));
  if (title !== undefined) await must("Set the name", await handleUpdatePage(contextFor(r, "PATCH", { title }), rowId));
}

async function addRow(r: Running, action: Extract<AutomationAction, { type: "add_row" }>, index: number): Promise<void> {
  const databaseId = parsePagePublicId(action.databaseId);
  if (!databaseId) throw new ActionFailed("Add a row: no such database");
  const id = await stableUuid(`${r.run.id}:${index}:${JSON.stringify(action)}`);
  // Made by an earlier try that stopped before it could say so.
  if ((await createPagesRepository(r.executor).getPage(r.automation.orgId as Uuid, id)).ok) return;
  const { title, values } = valuesFor(r, action.values);
  await must("Add a row", await handleCreateRow({ ...contextFor(r, "POST", { title: title ?? "", values }), rowId: id }, databaseId));
}

async function relatedRows(r: Running, through: string): Promise<Uuid[]> {
  const property = r.properties.find((p) => propertyPublicId(p.id) === through);
  const relation = property ? relationOf(property) : null;
  if (!relation) throw new ActionFailed("Set values: the relation is gone");
  const links = await relations.listLinks(r.executor, r.automation.orgId, relation.relation, relation.side, r.row.id, AUTOMATION_LIMITS.relatedRows, 0);
  if (links.length === 0) return [];
  // The author must still be able to write there, or nothing being set would look like success.
  if (!atLeast(await accessTo(r.access.bindings, r.author, r.automation.orgId as Uuid, otherDatabase(relation), r.requestId), "edit")) {
    throw new ActionFailed(r.access.failed() ? "Keeper could not check access" : "Set values: the author can't edit the related database, or it is gone");
  }
  const pages = createPagesRepository(r.executor);
  // Rows in the trash keep their links and are left alone, as are rows the author cannot open.
  const live: Uuid[] = [];
  for (const l of links) {
    const page = await pages.getPage(r.automation.orgId as Uuid, l.id as Uuid);
    if (!page.ok && page.error.kind !== "not_found") throw new ActionFailed("Set values: a related row could not be read");
    if (page.ok && !page.value.trashedAt) live.push(l.id as Uuid);
  }
  return filterReadable(r.access.bindings, r.author, r.automation.orgId as Uuid, live, (id) => id, r.requestId);
}

async function readRow(r: Running): Promise<Map<string, PropertyValue>> {
  const read = await createDatabasesRepository(r.executor).readValues(r.automation.orgId as Uuid, [r.row.id]);
  if (!read.ok) throw new ActionFailed("The row could not be read");
  return read.value.get(r.row.id) ?? new Map<string, PropertyValue>();
}

interface Words {
  message: string;
  title: string;
  /** The row's address in the app, or "" when it can't be made. */
  url: string;
  people: Map<string, { email: string; name: string }>;
}

/** A message with its tokens filled in, and who the ids in it and in `also` are. */
async function wordsFor(r: Running, template: string, values: Map<string, PropertyValue>, also: readonly string[] = []): Promise<Words> {
  const trigger = r.run.snapshot.changes.find((c) => r.automation.triggers.some((t) => t.type === "property.changed" && t.propertyId === c.propertyId)) ?? r.run.snapshot.changes[0];
  const changed = trigger ? r.properties.find((p) => propertyPublicId(p.id) === trigger.propertyId) : undefined;
  const mentioned = [trigger?.from, trigger?.to].flatMap((v) => (Array.isArray(v) ? (v as string[]) : []));
  const by = r.run.snapshot.actor;
  const ids = [...new Set([...also, ...peopleIn(r.properties, values), ...mentioned, by])].filter((id) => id.startsWith("usr_"));
  const people = await readUsers(r.env, ids, r.requestId);
  if (!people) throw new ActionFailed("The people it names could not be looked up");
  const names = new Map([...people].map(([id, p]) => [id, p.name]));
  const slug = await workspaceSlugAs(r.env, r.automation.orgId as Uuid, r.author, r.requestId);
  const origin = r.env.APP_ORIGIN?.replace(/\/+$/, "");
  const url = origin && slug ? `${origin}/w/${encodeURIComponent(slug)}/p/${pagePublicId(r.row.id)}` : "";
  const title = r.row.title || "Untitled";
  // A pull request's state is its own word (KU-7).
  const text = (v: unknown) => (trigger?.propertyId === GITHUB_STATE_PROPERTY ? String(v ?? "") : changed ? valueText(changed, v as PropertyValue, names) : "");
  const message = fillMessage(template, {
    title,
    url,
    actorName: names.get(by) ?? (by.startsWith("agc_") ? "An agent" : by.startsWith("view_") ? "A form" : by === GITHUB_ACTOR ? "GitHub" : "Someone"),
    old: text(trigger?.from),
    now: text(trigger?.to),
    properties: r.properties,
    values,
    names,
  });
  return { message, title, url, people };
}

async function notify(r: Running, action: Extract<AutomationAction, { type: "notify" }>, index: number): Promise<void> {
  const orgId = r.automation.orgId as Uuid;
  const values = await readRow(r);
  const wanted = new Set(action.to.userIds ?? []);
  if (action.to.personPropertyId) {
    const property = r.properties.find((p) => propertyPublicId(p.id) === action.to.personPropertyId && p.type === "person");
    if (!property) throw new ActionFailed("Notify: the property that says whom is gone");
    const people = values.get(property.id);
    if (Array.isArray(people)) for (const id of people) wanted.add(id);
  }
  const candidates = [...wanted].filter((u) => u.startsWith("usr_")).slice(0, 50);
  // One by one, kept as they are done: fifty people are more than one alarm may ask about (meter.ts).
  const done = [...r.run.doneRows];
  let words: Words | undefined;
  for (const userId of candidates) {
    if (done.includes(userId)) continue;
    if (r.meter.spent()) throw new Pause();
    // Nobody is told about a row they cannot open.
    const mayOpen = atLeast(await accessTo(r.access.bindings, { subjectId: userId, subjectType: "user" }, orgId, r.row.id, r.requestId), "view");
    // "No access" from a check that failed is not an answer: nobody would be told, and the log would say they were.
    if (r.access.failed()) throw new ActionFailed("Notify: Keeper could not check who may open the row");
    if (mayOpen) {
      words ??= await wordsFor(r, action.message, values, candidates);
      await tell(r, words, userId, index);
    }
    done.push(userId);
    if (!(await r.repo.rowsDone(r.automation.orgId, r.run.id, index, done))) throw new Changed();
  }
}

/** One person, in their inbox and by email, each once however often it is tried. */
async function tell(r: Running, { message, title, url, people }: Words, userId: string, index: number): Promise<void> {
  const { orgId } = r.automation;
  const itemId = await stableUuid(`${r.run.id}:${index}:${userId}`);
  await r.executor.execute(
    `INSERT OR IGNORE INTO kp_inbox_items (id, org_id, user_id, kind, page_id, block_id, actor, actor_type, message, created_at)
     VALUES ($1, $2, $3, 'automation', $4, '', $5, 'user', $6, $7)`,
    [itemId, orgId, userId, r.row.id, r.automation.author, message, r.now.toISOString()],
  );
  const address = people.get(userId)?.email;
  if (!r.env.NOTIFICATIONS_WORKER || !address) return;
  const sent = await enqueueNotification(
    r.env,
    { internalActor: INTERNAL_CALLER, actorSubjectType: r.author.subjectType, actorSubjectId: r.author.subjectId, requestId: r.requestId },
    {
      orgId,
      category: "product",
      templateKey: "automation.notify",
      templateData: { pageTitle: title, snippet: emailSnippet(message), link: url },
      recipient: { channel: "email", address },
      idempotencyKey: buildIdempotencyKey("automation.notify", itemId),
    },
  ).catch(() => ({ ok: false as const }));
  if (!sent.ok) throw new ActionFailed("Notify: an email could not be sent");
}

/** How long a message waits for its channel's turn before the run goes back in the queue. */
const SLACK_WAIT_MS = 5_000;

async function slack(r: Running, action: Extract<AutomationAction, { type: "slack" }>): Promise<void> {
  const { orgId } = r.automation;
  const repo = createSlackRepository(r.executor);
  const destination = await repo.get(orgId, action.destinationId);
  // Skipped, not failed: twenty new rows would turn the automation off as well, and mending the channel would not bring it back.
  if (!destination) throw new Skip("Slack: the channel was removed from Settings");
  if (destination.disabledAt) throw new Skip(`Slack: ${destination.name} is turned off in Settings`);
  // Before the row is read: a run behind a long wait costs little, and comes back when it is over.
  const wait = destination.nextSendMs - Date.now();
  if (wait > SLACK_WAIT_MS) throw new Pause(wait);
  const { message, title, url } = await wordsFor(r, action.message, await readRow(r));
  const result = await sendToSlack(r.env, repo, destination, { text: message.trim() || title, ...(url ? { link: { url, title } } : {}) }, SLACK_WAIT_MS);
  if (result.ok) return;
  if ("busy" in result) throw new Pause(SLACK_WAIT_MS);
  if (result.turnedOff) {
    const reason = (await repo.get(orgId, destination.id))?.disabledReason ?? null;
    await appendSlackEvent(r.executor, "slack.channel_turned_off", destination, { actorType: "system", actorId: "pages-worker", requestId: r.requestId }, `Turned off the Slack channel ${destination.name}`, { reason });
  }
  throw new ActionFailed(`Slack: ${result.problem}`, result.final);
}

async function emitEvent(r: Running, action: Extract<AutomationAction, { type: "emit_event" }>, index: number): Promise<void> {
  const hidden = await isHiddenFromWorkspace(r.executor, r.automation.orgId, r.row.id);
  const type: KeeperEventType = "automation.fired";
  const appended = await createEventsRepository(r.executor).appendEvent({
    id: await stableUuid(`${r.run.id}:${index}:event`),
    type,
    version: 1,
    source: "pages-worker",
    occurredAt: r.now,
    actorType: r.author.subjectType,
    actorId: r.author.subjectId,
    orgId: r.automation.orgId,
    subjectKind: "page",
    subjectId: r.row.id,
    subjectName: (await isUnnamed(r.executor, r.automation.orgId, { teamspaceId: r.row.teamspaceId })) ? UNNAMED : r.row.title || "Untitled",
    requestId: r.requestId,
    payload: {
      orgId: orgPublicId(r.automation.orgId),
      automationId: r.automation.id,
      databaseId: pagePublicId(r.automation.databaseId),
      name: hidden ? null : r.automation.name,
      label: hidden ? null : action.label,
      rowId: pagePublicId(r.row.id),
      title: hidden ? null : r.row.title,
    },
  });
  // The same id again answers a conflict: an earlier try sent it.
  if (!appended.ok && appended.error.kind !== "conflict") throw new ActionFailed("Send an event: it could not be saved");
}

async function perform(r: Running, action: AutomationAction, index: number): Promise<void> {
  switch (action.type) {
    case "add_row":
      return addRow(r, action, index);
    case "set_values": {
      if (!action.through) return setValues(r, r.row.id as Uuid, action.values);
      const done = [...r.run.doneRows];
      for (const id of await relatedRows(r, action.through)) {
        if (done.includes(id)) continue;
        if (r.meter.spent()) throw new Pause();
        await setValues(r, id, action.values);
        done.push(id);
        if (!(await r.repo.rowsDone(r.automation.orgId, r.run.id, index, done))) throw new Changed();
      }
      return;
    }
    case "notify":
      return notify(r, action, index);
    case "slack":
      return slack(r, action);
    case "emit_event":
      return emitEvent(r, action, index);
  }
}

function turnedOff(executor: SqlExecutor, automation: Automation, reason: AutomationDisabledReason, requestId: string): Promise<void> {
  return appendAutomationEvent(executor, "automation.disabled", automation, { actorType: "system", actorId: "pages-worker", requestId }, `Turned off the automation ${automation.name}`, { reason });
}

/** After runs failed: an automation that only ever fails is turned off. */
async function turnOffIfFailing(executor: SqlExecutor, repo: AutomationsRepository, orgId: string, automationId: string, requestId: string): Promise<void> {
  if (!(await repo.failedInARow(orgId, automationId, FAILURES_TO_DISABLE))) return;
  const automation = await repo.get(orgId, automationId);
  if (automation && (await repo.disable(orgId, automationId, "repeated_failures", new Date().toISOString(), automation.author))) {
    await turnedOff(executor, automation, "repeated_failures", requestId);
  }
}

/** One claimed run, to its end or to where this alarm's calls run out. */
async function runOne(meter: Meter, executor: SqlExecutor, repo: AutomationsRepository, run: AutomationRun, now: Date): Promise<void> {
  const env = meter.env;
  const orgId = run.orgId as Uuid;
  const requestId = `automation-${run.id}`;
  const at = () => new Date().toISOString();
  try {
    const automation = await repo.get(orgId, run.automationId);
    if (!automation) throw new Skip("The automation was deleted");
    if (!automation.enabled) throw new Skip("The automation was turned off");
    const access = watched(env);
    if (!access) throw new ActionFailed("Keeper could not check access");
    const author = await authorOf(env, repo, automation, requestId);
    if (!author) {
      if (await repo.disable(orgId, automation.id, "author_lost_access", at(), automation.author)) await turnedOff(executor, automation, "author_lost_access", requestId);
      throw new Skip("The API key it runs as is revoked or has expired");
    }
    const pages = createPagesRepository(executor);
    const database = await pages.getPage(orgId, automation.databaseId as Uuid);
    if (!database.ok && database.error.kind !== "not_found") throw new ActionFailed("The database could not be read");
    if (!database.ok || database.value.trashedAt) throw new Skip("The database is in the trash");
    const level = await accessTo(access.bindings, author, orgId, automation.databaseId, requestId);
    if (!atLeast(level, "edit")) {
      if (access.failed()) throw new ActionFailed("Keeper could not check access");
      if (await repo.disable(orgId, automation.id, "author_lost_access", at(), automation.author)) await turnedOff(executor, automation, "author_lost_access", requestId);
      throw new Skip("Its author can no longer edit this database");
    }
    const row = await pages.getPage(orgId, run.rowId as Uuid);
    if (!row.ok && row.error.kind !== "not_found") throw new ActionFailed("The row could not be read");
    if (!row.ok || row.value.trashedAt) throw new Skip("The row is in the trash");
    if (!atLeast(await accessTo(access.bindings, author, orgId, run.rowId, requestId), "view")) {
      if (access.failed()) throw new ActionFailed("Keeper could not check access");
      throw new Skip("Its author can't open this row");
    }
    const properties = await createDatabasesRepository(executor).listProperties(orgId, automation.databaseId);
    if (!properties.ok) throw new ActionFailed("The database could not be read");
    const running: Running = { env, access, meter, repo, executor, automation, run, row: row.value, properties: properties.value, author, requestId, now };
    for (let i = run.doneActions; i < automation.actions.length; i += 1) {
      if (meter.spent()) throw new Pause();
      await perform(running, automation.actions[i]!, i);
      if (!(await repo.actionDone(orgId, run.id, i + 1))) throw new Changed();
      running.run = { ...running.run, doneRows: [] };
      // The next action reads the row as this one left it.
      const again = await pages.getPage(orgId, run.rowId as Uuid);
      if (again.ok) running.row = again.value;
    }
    await repo.finish(orgId, run.id, "succeeded", null, at());
  } catch (thrown) {
    // Membership or policy gave no answer (KT-4: access throws then).
    const err = thrown instanceof AccessUnavailableError ? new ActionFailed("Keeper could not check access") : thrown;
    // Whatever stopped it, a place in the old list of actions is no place in the new one.
    if (await repo.stopChanged(orgId, run.id, at())) return;
    // Changed, and yet not by that: another alarm has taken the run over. It is that one's to finish.
    if (err instanceof Changed) return;
    if (err instanceof Pause) return repo.pause(orgId, run.id, (err.afterMs > 0 ? new Date(Date.now() + err.afterMs) : now).toISOString());
    if (err instanceof Skip) return repo.finish(orgId, run.id, "skipped", err.message, at());
    const message = err instanceof ActionFailed ? err.message.slice(0, 300) : "Something went wrong";
    if (!(err instanceof ActionFailed)) console.warn(JSON.stringify({ msg: "automation run failed", run: run.id, error: err instanceof Error ? err.message : String(err) }));
    const wait = err instanceof ActionFailed && err.final ? undefined : RUN_RETRY_MINUTES[run.attempts - 1];
    if (wait !== undefined) {
      await repo.requeue(orgId, run.id, message, new Date(now.getTime() + wait * 60_000).toISOString());
      return;
    }
    await repo.finish(orgId, run.id, "failed", message, at());
    await turnOffIfFailing(executor, repo, orgId, run.automationId, requestId);
  }
}

export async function runDueAutomations(given: Env, orgId: Uuid, now: Date = new Date(), meter: Meter = metered(given)): Promise<RunSummary> {
  const env = meter.env;
  if (!env.PLATFORM_DB) return { ran: 0, next: null };
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createAutomationsRepository(executor);
    for (const id of await repo.sweep(orgId, now)) await turnOffIfFailing(executor, repo, orgId, id, `automation-sweep-${orgId}`);
    let ran = 0;
    for (const id of await repo.due(orgId, now.toISOString(), RUNS_PER_ALARM)) {
      if (meter.spent()) break;
      const run = await repo.claim(orgId, id, now.toISOString());
      if (!run) continue;
      ran += 1;
      await runOne(meter, executor, repo, run, now);
    }
    return { ran, next: await repo.nextDue(orgId) };
  } finally {
    await executor.dispose();
  }
}
