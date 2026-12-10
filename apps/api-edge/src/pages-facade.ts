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
const ORG_TRASH_RE = new RegExp(`^${ORG}\\/trash$`);
const ORG_FAVORITES_RE = new RegExp(`^${ORG}\\/favorites$`);
const ORG_FAVORITE_ID_RE = new RegExp(`^${ORG}\\/favorites\\/[^/]+$`);
const ORG_RECENTS_RE = new RegExp(`^${ORG}\\/recents$`);

/** Each route with the methods pages-worker answers on it. */
const ROUTES: ReadonlyArray<{ pattern: RegExp; methods: ReadonlySet<string> }> = [
  { pattern: ORG_PAGES_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_PAGE_ID_RE, methods: new Set(["GET", "PATCH", "DELETE"]) },
  { pattern: ORG_PAGE_RESTORE_RE, methods: new Set(["POST"]) },
  { pattern: ORG_PAGE_DOC_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_PAGE_BLOCKS_RE, methods: new Set(["GET"]) },
  { pattern: ORG_TRASH_RE, methods: new Set(["GET"]) },
  { pattern: ORG_FAVORITES_RE, methods: new Set(["GET"]) },
  { pattern: ORG_FAVORITE_ID_RE, methods: new Set(["PUT", "DELETE"]) },
  { pattern: ORG_RECENTS_RE, methods: new Set(["GET"]) },
];

const FORWARDED_HEADERS = ["content-type", "traceparent", "idempotency-key"];

// The methods whose body pages-worker reads. PUT /favorites/{id} carries none.
const BODY_METHODS: ReadonlySet<string> = new Set(["POST", "PATCH"]);

export function isPagesRoute(pathname: string): boolean {
  return ROUTES.some((route) => route.pattern.test(pathname));
}

/**
 * A document save: `POST …/pages/{id}/doc`. An editor sends one every second
 * or two for as long as someone types, from every open tab, so it has its own
 * rate-limit family and stays out of the idempotency store.
 */
export function isPageDocSave(pathname: string, method: string): boolean {
  return method === "POST" && ORG_PAGE_DOC_RE.test(pathname);
}

/** The rate-limit family a pages request is counted under. */
export function pagesRouteFamily(pathname: string, method: string): RouteFamily {
  return isPageDocSave(pathname, method) ? "pages_doc" : "pages";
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
        // A document save has no idempotency semantics to hand on.
        if (docSave && name === "idempotency-key") continue;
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
      // so a document save of well over a megabyte costs the edge no memory
      // and meets no size limit before pages-worker's own.
      if (BODY_METHODS.has(request.method)) {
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
        return withEdgeTimings(res, requestId, docSave ? "edge.pages_doc" : "edge.pages", timings);
      } catch {
        return errorResponse("internal_error", "Pages service unavailable", 503, requestId);
      }
    },
    // Merging a Yjs update is idempotent by nature: sending it twice changes
    // nothing. A replay store would add a KV write per save and could hand a
    // retry an answer (`seq`, the missing diff) that is already out of date.
    docSave ? { idempotency: "off" } : undefined,
  );
}
