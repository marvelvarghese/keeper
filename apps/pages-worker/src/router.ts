import type { Uuid } from "@saas/db/ids";
import type { ActorContext } from "./authz.js";
import type { Env } from "./env.js";
import {
  handleDeleteFavorite,
  handleListFavorites,
  handleListRecents,
  handleListTrash,
  handlePutFavorite,
} from "./handlers/collections.js";
import { handleGetDoc, handleListBlocks, handleMergeDoc } from "./handlers/doc.js";
import { handleHealth } from "./handlers/health.js";
import {
  handleCreatePage,
  handleDeletePage,
  handleGetPage,
  handleListPages,
  handleRestorePage,
  handleUpdatePage,
} from "./handlers/pages.js";
import { pageNotFound, type RouteContext } from "./handlers/shared.js";
import { errorResponse, methodNotAllowed, notFound } from "./http.js";
import { generateRequestId, parseOrgPublicId, parsePagePublicId } from "./ids.js";

// The internal paths ARE the public ones: api-edge authenticates the caller,
// sets the actor headers and forwards `/v1/organizations/{org}/…` unchanged,
// exactly as it does for projects-worker. This worker is not publicly
// routable, so it trusts those headers.

const REQUEST_ID_RE = /^[\w-]{1,128}$/;

function resolveRequestId(request: Request): string {
  const header = request.headers.get("x-request-id");
  if (header && REQUEST_ID_RE.test(header)) return header;
  return generateRequestId();
}

function resolveActor(request: Request): ActorContext | null {
  const subjectId = request.headers.get("x-actor-subject-id");
  const subjectType = request.headers.get("x-actor-subject-type");
  if (!subjectId || !subjectType) return null;
  return { subjectId, subjectType };
}

// Everything under one organization: the first capture is the org, the second
// the rest of the path.
const ORG_SCOPED_RE = /^\/v1\/organizations\/([^/]+)\/(pages|trash|favorites|recents)(?:\/(.*))?$/;

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
type PageHandler = (ctx: RouteContext, pageId: Uuid) => Promise<Response>;
type CollectionHandler = (ctx: RouteContext) => Promise<Response>;

const PAGES: Partial<Record<Method, CollectionHandler>> = {
  POST: handleCreatePage,
  GET: handleListPages,
};
const PAGE: Partial<Record<Method, PageHandler>> = {
  GET: handleGetPage,
  PATCH: handleUpdatePage,
  DELETE: handleDeletePage,
};
const PAGE_RESTORE: Partial<Record<Method, PageHandler>> = { POST: handleRestorePage };
const PAGE_DOC: Partial<Record<Method, PageHandler>> = { GET: handleGetDoc, POST: handleMergeDoc };
const PAGE_BLOCKS: Partial<Record<Method, PageHandler>> = { GET: handleListBlocks };
const TRASH: Partial<Record<Method, CollectionHandler>> = { GET: handleListTrash };
const FAVORITES: Partial<Record<Method, CollectionHandler>> = { GET: handleListFavorites };
const FAVORITE: Partial<Record<Method, PageHandler>> = {
  PUT: handlePutFavorite,
  DELETE: handleDeleteFavorite,
};
const RECENTS: Partial<Record<Method, CollectionHandler>> = { GET: handleListRecents };

interface Matched {
  collection?: Partial<Record<Method, CollectionHandler>>;
  page?: { handlers: Partial<Record<Method, PageHandler>>; publicId: string };
}

function match(resource: string, rest: string | undefined): Matched | null {
  const segments = rest ? rest.split("/") : [];
  if (segments.some((segment) => segment.length === 0)) return null;
  const [first, second, ...more] = segments;

  if (resource === "pages") {
    if (first === undefined) return { collection: PAGES };
    if (second === undefined) return { page: { handlers: PAGE, publicId: first } };
    if (more.length > 0) return null;
    if (second === "restore") return { page: { handlers: PAGE_RESTORE, publicId: first } };
    if (second === "doc") return { page: { handlers: PAGE_DOC, publicId: first } };
    if (second === "blocks") return { page: { handlers: PAGE_BLOCKS, publicId: first } };
    return null;
  }
  if (resource === "favorites") {
    if (first === undefined) return { collection: FAVORITES };
    if (second === undefined) return { page: { handlers: FAVORITE, publicId: first } };
    return null;
  }
  if (first !== undefined) return null;
  if (resource === "trash") return { collection: TRASH };
  if (resource === "recents") return { collection: RECENTS };
  return null;
}

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const requestId = resolveRequestId(request);

  try {
    if (url.pathname === "/health" && request.method === "GET") {
      return handleHealth(env, requestId);
    }

    const scoped = url.pathname.match(ORG_SCOPED_RE);
    if (!scoped) return notFound(requestId, url.pathname);
    const matched = match(scoped[2]!, scoped[3]);
    if (!matched) return notFound(requestId, url.pathname);

    // An unknown organization is a 404, never a 400: the baseline does not
    // say which part of a path it did not like.
    const orgId = parseOrgPublicId(scoped[1]!);
    if (!orgId) return errorResponse("not_found", "Not found", 404, requestId);

    const method = request.method as Method;
    if (matched.collection) {
      const handler = matched.collection[method];
      if (!handler) return methodNotAllowed(requestId);
      const actor = resolveActor(request);
      if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      return await handler({ request, env, requestId, actor, orgId });
    }

    const { handlers, publicId } = matched.page!;
    const handler = handlers[method];
    if (!handler) return methodNotAllowed(requestId);
    const actor = resolveActor(request);
    if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
    const pageId = parsePagePublicId(publicId);
    if (!pageId) return pageNotFound(requestId);
    return await handler({ request, env, requestId, actor, orgId }, pageId);
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  }
}
