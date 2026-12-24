import type { Env } from "./env.js";
import { errorResponse, withEdgeTimings } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import type { RouteFamily } from "./rate-limit.js";
import { resolveActor } from "./resolve-actor.js";
import { createTimings } from "@saas/contracts/timing";

// Pages, their documents, the trash and the two per-member lists, all served
// by pages-worker. Its internal paths ARE the public ones, so a matched
// request is forwarded with its path and query string unchanged.
//
// Every pattern is anchored at both ends: a path under one of these prefixes
// that is not listed here does not match, and `index.ts` answers it 404.

const ORG = "\\/v1\\/organizations\\/[^/]+";
const ORG_PAGES_RE = new RegExp(`^${ORG}\\/pages$`);
const ORG_PAGE_ID_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+$`);
const ORG_PAGE_RESTORE_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/restore$`);
const ORG_PAGE_DOC_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/doc$`);
const ORG_PAGE_BLOCKS_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/blocks$`);
// KU-1: a page's content as Markdown, read and appended to.
const ORG_PAGE_CONTENT_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/content$`);
const ORG_PAGE_SEED_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/seed$`);
const ORG_PAGE_FILES_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/files$`);
const ORG_PAGE_VERSIONS_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/versions$`);
const ORG_PAGE_VERSION_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/versions\\/[^/]+$`);
const ORG_PAGE_VERSION_RESTORE_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/versions\\/[^/]+\\/restore$`);
const ORG_PAGE_COMMENTS_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/comments$`);
const ORG_PAGE_COMMENT_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/comments\\/[^/]+$`);
const ORG_INBOX_RE = new RegExp(`^${ORG}\\/inbox$`);
const ORG_INBOX_READ_ALL_RE = new RegExp(`^${ORG}\\/inbox\\/read-all$`);
const ORG_INBOX_ITEM_RE = new RegExp(`^${ORG}\\/inbox\\/[^/]+$`);
// KD-4: databases, a row's values, and My tasks.
const ORG_DATABASE_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+$`);
const ORG_DATABASE_COLLECTION_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+\\/(properties|views)$`);
const ORG_DATABASE_ITEM_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+\\/(properties|views)\\/[^/]+$`);
const ORG_DATABASE_ROWS_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+\\/rows$`);
const ORG_DATABASE_QUERY_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+\\/query$`);
// KU-6: Slack channels.
const ORG_SLACK_RE = new RegExp(`^${ORG}\\/slack-destinations$`);
const ORG_SLACK_ITEM_RE = new RegExp(`^${ORG}\\/slack-destinations\\/[^/]+$`);
const ORG_SLACK_TEST_RE = new RegExp(`^${ORG}\\/slack-destinations\\/[^/]+\\/test$`);
// KX-6: the channel meeting notes are posted to.
const ORG_NOTE_POSTS_RE = new RegExp(`^${ORG}\\/note-posts$`);
// KU-4: a database's automations and their runs.
const ORG_AUTOMATIONS_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+\\/automations$`);
const ORG_AUTOMATION_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+\\/automations\\/[^/]+$`);
const ORG_AUTOMATION_RUNS_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+\\/automations\\/[^/]+\\/runs$`);
const ORG_AUTOMATION_RETRY_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+\\/automations\\/[^/]+\\/runs\\/[^/]+\\/retry$`);
// KA-4: grouped counts and sums.
// KA-7: a form view's public link, and a member's answers.
const ORG_FORM_LINK_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+\\/views\\/[^/]+\\/form-link$`);
const ORG_FORM_SUBMISSIONS_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+\\/views\\/[^/]+\\/submissions$`);
const ORG_DATABASE_AGGREGATE_RE = new RegExp(`^${ORG}\\/databases\\/[^/]+\\/aggregate$`);
const ORG_PAGE_VALUES_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/values$`);
// KA-2: a row's links for one relation property.
// KA-3: a formula checked against a database.
const ORG_FORMULA_CHECK_RE = new RegExp(`^${ORG}\\/formulas\\/check$`);
const ORG_PAGE_RELATIONS_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/relations\\/[^/]+$`);
const ORG_MY_TASKS_RE = new RegExp(`^${ORG}\\/my-tasks$`);
// KS-2: full-text search, and a page's backlinks.
const ORG_SEARCH_RE = new RegExp(`^${ORG}\\/search$`);
const ORG_PAGE_BACKLINKS_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/backlinks$`);
// KE-3: what a person or company is linked to.
const ORG_PAGE_LINKED_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/linked$`);
const ORG_PAGE_LINK_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/linked\\/[^/]+$`);
// KE-7: a person or company copied to a teamspace, and two rows made one.
const ORG_PAGE_SHARE_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/share$`);
const ORG_PAGE_MERGE_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/merge\\/[^/]+$`);
// KB-7: the caller's reminders.
const ORG_REMINDERS_RE = new RegExp(`^${ORG}\\/reminders$`);
// KB-5: what a link embeds as.
const ORG_EMBEDS_RESOLVE_RE = new RegExp(`^${ORG}\\/embeds\\/resolve$`);
// KB-4: synced blocks and their documents.
const ORG_SYNCED_BLOCKS_RE = new RegExp(`^${ORG}\\/synced-blocks$`);
const ORG_SYNCED_BLOCK_RE = new RegExp(`^${ORG}\\/synced-blocks\\/[^/]+$`);
const ORG_SYNCED_DOC_RE = new RegExp(`^${ORG}\\/synced-blocks\\/[^/]+\\/doc$`);
// KS-7: who has access, sharing, restriction, guests and what was shared with the caller.
const ORG_PAGE_ACCESS_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/access$`);
const ORG_PAGE_GRANTS_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/grants$`);
const ORG_PAGE_GRANT_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/grants\\/[^/]+$`);
const ORG_PAGE_RESTRICTION_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/restriction$`);
const ORG_PAGE_RECLAIM_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/access\\/reclaim$`);
const ORG_SHARED_RE = new RegExp(`^${ORG}\\/shared$`);
const ORG_GUESTS_RE = new RegExp(`^${ORG}\\/guests$`);
const ORG_GUEST_RE = new RegExp(`^${ORG}\\/guests\\/[^/]+$`);
const ORG_RESTRICTED_PAGES_RE = new RegExp(`^${ORG}\\/restricted-pages$`);
const SHARED_WITH_ME_RE = /^\/v1\/shared-with-me$/;
// KS-9: publish to the web.
const ORG_PAGE_PUBLIC_LINK_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/public-link$`);
const ORG_FILE_ID_RE = new RegExp(`^${ORG}\\/files\\/[^/]+$`);
const ORG_LINK_PREVIEWS_RE = new RegExp(`^${ORG}\\/link-previews$`);
const ORG_TRASH_RE = new RegExp(`^${ORG}\\/trash$`);
const ORG_FAVORITES_RE = new RegExp(`^${ORG}\\/favorites$`);
const ORG_FAVORITE_ID_RE = new RegExp(`^${ORG}\\/favorites\\/[^/]+$`);
const ORG_RECENTS_RE = new RegExp(`^${ORG}\\/recents$`);
// KR-6: a page, or its subtree, exported (a file or a zip, streamed through).
const ORG_PAGE_EXPORT_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/export$`);
// KR-4: import jobs. POST /imports carries the zip as its raw body.
const ORG_IMPORTS_RE = new RegExp(`^${ORG}\\/imports$`);
const ORG_IMPORT_ID_RE = new RegExp(`^${ORG}\\/imports\\/[^/]+$`);
const ORG_IMPORT_CANCEL_RE = new RegExp(`^${ORG}\\/imports\\/[^/]+\\/cancel$`);
// KR-7: templates. Mark or unmark a page; list them; use one.
const ORG_PAGE_TEMPLATE_RE = new RegExp(`^${ORG}\\/pages\\/[^/]+\\/template$`);
const ORG_TEMPLATES_RE = new RegExp(`^${ORG}\\/templates$`);
const ORG_TEMPLATE_USE_RE = new RegExp(`^${ORG}\\/templates\\/[^/]+\\/use$`);
const ORG_AGENT_CONNECTIONS_RE = new RegExp(`^${ORG}\\/agent-connections$`);
const ORG_AGENT_CONNECTION_ID_RE = new RegExp(`^${ORG}\\/agent-connections\\/[^/]+$`);

const ORG_WORKSPACE_SETTINGS_RE = /^\/v1\/organizations\/[^/]+\/workspace-settings$/;
const ORG_UNPUBLISH_ALL_RE = /^\/v1\/organizations\/[^/]+\/workspace-settings\/unpublish-all$/;
// KE-1: the member's People, Companies and Tasks.
const ORG_KNOWLEDGE_RE = new RegExp(`^${ORG}\\/knowledge$`);
const ORG_KNOWLEDGE_ROLE_RE = new RegExp(`^${ORG}\\/knowledge\\/[^/]+$`);
const ORG_TEAMSPACES_RE = /^\/v1\/organizations\/[^/]+\/teamspaces$/;
const ORG_TEAMSPACE_ID_RE = /^\/v1\/organizations\/[^/]+\/teamspaces\/[^/]+$/;
const ORG_TEAMSPACE_ACTION_RE = /^\/v1\/organizations\/[^/]+\/teamspaces\/[^/]+\/(archive|unarchive|join)$/;

/**
 * Each route with the methods pages-worker answers on it. A route added here
 * is documented in docs/api/openapi.yaml or listed as undocumented, with a
 * reason, in tests/api-edge/src/openapi-coverage.test.ts (KU-1).
 */
export const ROUTES: ReadonlyArray<{ pattern: RegExp; methods: ReadonlySet<string> }> = [
  { pattern: ORG_PAGES_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_PAGE_ID_RE, methods: new Set(["GET", "PATCH", "DELETE"]) },
  { pattern: ORG_PAGE_RESTORE_RE, methods: new Set(["POST"]) },
  { pattern: ORG_PAGE_DOC_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_PAGE_BLOCKS_RE, methods: new Set(["GET"]) },
  { pattern: ORG_PAGE_CONTENT_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_PAGE_SEED_RE, methods: new Set(["POST"]) },
  { pattern: ORG_PAGE_FILES_RE, methods: new Set(["POST"]) },
  // KC-4: history.
  { pattern: ORG_PAGE_VERSIONS_RE, methods: new Set(["GET"]) },
  { pattern: ORG_PAGE_VERSION_RE, methods: new Set(["GET"]) },
  { pattern: ORG_PAGE_VERSION_RESTORE_RE, methods: new Set(["POST"]) },
  // KC-6: comments.
  { pattern: ORG_PAGE_COMMENTS_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_PAGE_COMMENT_RE, methods: new Set(["PATCH", "DELETE"]) },
  // KC-9: a member's own inbox. read-all before the item pattern, which it also matches.
  { pattern: ORG_INBOX_RE, methods: new Set(["GET"]) },
  { pattern: ORG_INBOX_READ_ALL_RE, methods: new Set(["POST"]) },
  { pattern: ORG_INBOX_ITEM_RE, methods: new Set(["PATCH"]) },
  { pattern: ORG_DATABASE_RE, methods: new Set(["GET"]) },
  { pattern: ORG_DATABASE_COLLECTION_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_DATABASE_ITEM_RE, methods: new Set(["PATCH", "DELETE"]) },
  { pattern: ORG_SLACK_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_SLACK_ITEM_RE, methods: new Set(["PATCH", "DELETE"]) },
  { pattern: ORG_SLACK_TEST_RE, methods: new Set(["POST"]) },
  { pattern: ORG_NOTE_POSTS_RE, methods: new Set(["GET", "PUT"]) },
  { pattern: ORG_AUTOMATIONS_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_AUTOMATION_RE, methods: new Set(["PATCH", "DELETE"]) },
  { pattern: ORG_AUTOMATION_RUNS_RE, methods: new Set(["GET"]) },
  { pattern: ORG_AUTOMATION_RETRY_RE, methods: new Set(["POST"]) },
  { pattern: ORG_DATABASE_ROWS_RE, methods: new Set(["POST"]) },
  { pattern: ORG_DATABASE_QUERY_RE, methods: new Set(["POST"]) },
  { pattern: ORG_PAGE_VALUES_RE, methods: new Set(["PATCH"]) },
  { pattern: ORG_PAGE_RELATIONS_RE, methods: new Set(["GET", "PUT", "POST"]) },
  { pattern: ORG_FORMULA_CHECK_RE, methods: new Set(["POST"]) },
  { pattern: ORG_DATABASE_AGGREGATE_RE, methods: new Set(["POST"]) },
  { pattern: ORG_FORM_LINK_RE, methods: new Set(["PUT", "DELETE"]) },
  { pattern: ORG_FORM_SUBMISSIONS_RE, methods: new Set(["POST"]) },
  { pattern: ORG_MY_TASKS_RE, methods: new Set(["GET"]) },
  { pattern: ORG_SEARCH_RE, methods: new Set(["GET"]) },
  { pattern: ORG_PAGE_BACKLINKS_RE, methods: new Set(["GET"]) },
  { pattern: ORG_PAGE_LINKED_RE, methods: new Set(["GET"]) },
  { pattern: ORG_PAGE_LINK_RE, methods: new Set(["DELETE"]) },
  { pattern: ORG_PAGE_SHARE_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_PAGE_MERGE_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_EMBEDS_RESOLVE_RE, methods: new Set(["GET"]) },
  { pattern: ORG_REMINDERS_RE, methods: new Set(["GET"]) },
  { pattern: ORG_SYNCED_BLOCKS_RE, methods: new Set(["POST"]) },
  { pattern: ORG_SYNCED_BLOCK_RE, methods: new Set(["GET"]) },
  { pattern: ORG_SYNCED_DOC_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_PAGE_ACCESS_RE, methods: new Set(["GET"]) },
  { pattern: ORG_PAGE_GRANTS_RE, methods: new Set(["PUT"]) },
  { pattern: ORG_PAGE_GRANT_RE, methods: new Set(["DELETE"]) },
  { pattern: ORG_PAGE_RESTRICTION_RE, methods: new Set(["PUT", "DELETE"]) },
  { pattern: ORG_PAGE_RECLAIM_RE, methods: new Set(["POST"]) },
  { pattern: ORG_SHARED_RE, methods: new Set(["GET"]) },
  { pattern: ORG_GUESTS_RE, methods: new Set(["GET"]) },
  { pattern: ORG_GUEST_RE, methods: new Set(["DELETE"]) },
  { pattern: ORG_RESTRICTED_PAGES_RE, methods: new Set(["GET"]) },
  { pattern: SHARED_WITH_ME_RE, methods: new Set(["GET"]) },
  { pattern: ORG_PAGE_PUBLIC_LINK_RE, methods: new Set(["GET", "PUT", "DELETE"]) },
  { pattern: ORG_FILE_ID_RE, methods: new Set(["GET"]) },
  { pattern: ORG_LINK_PREVIEWS_RE, methods: new Set(["POST"]) },
  { pattern: ORG_TRASH_RE, methods: new Set(["GET"]) },
  { pattern: ORG_FAVORITES_RE, methods: new Set(["GET"]) },
  { pattern: ORG_FAVORITE_ID_RE, methods: new Set(["PUT", "DELETE"]) },
  { pattern: ORG_RECENTS_RE, methods: new Set(["GET"]) },
  { pattern: ORG_PAGE_EXPORT_RE, methods: new Set(["GET"]) },
  { pattern: ORG_IMPORTS_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_IMPORT_ID_RE, methods: new Set(["GET"]) },
  { pattern: ORG_IMPORT_CANCEL_RE, methods: new Set(["POST"]) },
  { pattern: ORG_PAGE_TEMPLATE_RE, methods: new Set(["PUT", "DELETE"]) },
  { pattern: ORG_TEMPLATES_RE, methods: new Set(["GET"]) },
  { pattern: ORG_TEMPLATE_USE_RE, methods: new Set(["POST"]) },
  // KT-5: what the workspace lets its people do.
  { pattern: ORG_WORKSPACE_SETTINGS_RE, methods: new Set(["GET", "PATCH"]) },
  { pattern: ORG_UNPUBLISH_ALL_RE, methods: new Set(["POST"]) },
  // KE-1: the member's People, Companies and Tasks.
  { pattern: ORG_KNOWLEDGE_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_KNOWLEDGE_ROLE_RE, methods: new Set(["PUT", "DELETE"]) },
  // KT-2: teamspaces.
  { pattern: ORG_TEAMSPACES_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_TEAMSPACE_ID_RE, methods: new Set(["PATCH"]) },
  { pattern: ORG_TEAMSPACE_ACTION_RE, methods: new Set(["POST"]) },
  { pattern: ORG_AGENT_CONNECTIONS_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_AGENT_CONNECTION_ID_RE, methods: new Set(["DELETE"]) },
];

const FORWARDED_HEADERS = [
  "content-type",
  "content-length",
  "x-file-name",
  "traceparent",
  "idempotency-key",
];

// The methods whose body is handed on. A PUT's is, but for those that carry
// none: named here, as a route left off a list of those that do reaches
// pages-worker empty and is refused (KX-6's was).
const BODY_METHODS: ReadonlySet<string> = new Set(["POST", "PATCH", "PUT"]);
const PUT_WITHOUT_BODY: readonly RegExp[] = [ORG_FAVORITE_ID_RE, ORG_PAGE_RESTRICTION_RE, ORG_PAGE_TEMPLATE_RE, ORG_FORM_LINK_RE];

function forwardsBody(method: string, pathname: string): boolean {
  if (!BODY_METHODS.has(method)) return false;
  return method !== "PUT" || !PUT_WITHOUT_BODY.some((re) => re.test(pathname));
}

export function isPagesRoute(pathname: string): boolean {
  return ROUTES.some((route) => route.pattern.test(pathname));
}

/**
 * A document save: `POST …/pages/{id}/doc`. An editor sends one every second
 * or two for as long as someone types, from every open tab, so it has its own
 * rate-limit family and stays out of the idempotency store.
 */
export function isPageDocSave(pathname: string, method: string): boolean {
  // KB-4: a synced block's document is saved the same way, as often.
  return method === "POST" && (ORG_PAGE_DOC_RE.test(pathname) || ORG_SYNCED_DOC_RE.test(pathname));
}

/**
 * A binary file upload: `POST …/pages/{id}/files`. Streams unread through the
 * edge, counts in the `files` rate-limit family, and skips the idempotency
 * store (a streamed binary body is not replayable).
 */
export function isPageFileUpload(pathname: string, method: string): boolean {
  return (method === "POST" && ORG_PAGE_FILES_RE.test(pathname)) || isImportUpload(pathname, method);
}

/**
 * KR-4: starting an import uploads its zip: `POST …/imports`. Streamed and
 * counted like a file upload (the `files` family), never replayed.
 */
export function isImportUpload(pathname: string, method: string): boolean {
  return method === "POST" && ORG_IMPORTS_RE.test(pathname);
}

/**
 * Creating an agent connection returns a one-time plaintext bearer token in its
 * 201 body: it must NEVER be cached in `IDEMPOTENCY_KV` or replayed.
 */
export function isAgentConnectionCreate(pathname: string, method: string): boolean {
  return method === "POST" && ORG_AGENT_CONNECTIONS_RE.test(pathname);
}

/** The rate-limit family a pages request is counted under. */
export function pagesRouteFamily(pathname: string, method: string): RouteFamily {
  if (isPageDocSave(pathname, method)) return "pages_doc";
  if (isPageFileUpload(pathname, method)) return "files";
  return "pages";
}

export async function handlePagesRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  const route = ROUTES.find((candidate) => candidate.pattern.test(pathname));
  if (!route || !route.methods.has(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  const docSave = isPageDocSave(pathname, request.method);
  const fileUpload = isPageFileUpload(pathname, request.method);
  const agentConnectionCreate = isAgentConnectionCreate(pathname, request.method);
  const skipIdempotency = docSave || fileUpload || agentConnectionCreate;

  return replayOrExecute(
    request,
    requestId,
    env,
    pagesRouteFamily(pathname, request.method),
    async () => {
      if (!env.IDENTITY_WORKER) {
        return errorResponse("internal_error", "Authentication service unavailable", 503, requestId);
      }

      if (!env.PAGES_WORKER) {
        return errorResponse("internal_error", "Pages service unavailable", 503, requestId);
      }

      const timings = createTimings();
      const endTotal = timings.start("edge_total");
      const sessionResult = await timings.measure("edge_auth", () => resolveActor(request, env, requestId));
      if ("error" in sessionResult) {
        return sessionResult.error;
      }

      const headers = new Headers();
      headers.set("x-request-id", requestId);
      headers.set("x-actor-subject-id", sessionResult.subjectId);
      headers.set("x-actor-subject-type", sessionResult.subjectType);
      headers.set("x-actor-email", sessionResult.email);
      for (const name of FORWARDED_HEADERS) {
        // Document saves and streamed file uploads have no idempotency store semantics.
        if (skipIdempotency && name === "idempotency-key") continue;
        const value = request.headers.get(name);
        if (value) headers.set(name, value);
      }

      const url = new URL(request.url);
      const target = new URL(pathname + url.search, "https://pages.internal");

      const init: RequestInit = {
        method: request.method,
        headers,
      };

      // The body is handed on as the stream it arrived as — never read here,
      // so a document save or file upload costs the edge no memory and meets
      // no size limit before pages-worker's own.
      if (forwardsBody(request.method, pathname)) {
        init.body = request.body;
      }

      try {
        const downstream = await timings.measure("edge_downstream", () =>
          env.PAGES_WORKER!.fetch(target.toString(), init),
        );
        const res = new Response(downstream.body, {
          status: downstream.status,
          headers: downstream.headers,
        });
        endTotal();
        const routeTag = docSave ? "edge.pages_doc" : fileUpload ? "edge.files" : "edge.pages";
        return withEdgeTimings(res, requestId, routeTag, timings);
      } catch {
        return errorResponse("internal_error", "Pages service unavailable", 503, requestId);
      }
    },
    skipIdempotency ? { idempotency: "off" } : undefined,
  );
}
