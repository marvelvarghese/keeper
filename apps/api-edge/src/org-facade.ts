import type { Env } from "./env.js";
import { errorResponse, withEdgeTimings } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { resolveActor } from "./resolve-actor.js";
import { createTimings } from "@saas/contracts/timing";
import { APP_ORIGIN_HEADER, resolveAppOrigin } from "./app-origin.js";
import { withMemberNames } from "./member-names.js";

/** What an invitation link may show its holder (KP-6); a signed-in caller, no org in the path. */
export const INVITATION_PREVIEW_PATH = "/v1/invitations/preview";

const ORG_ROUTES: Record<string, string> = {
  "/v1/organizations": "POST|GET",
  [INVITATION_PREVIEW_PATH]: "POST",
};

const ORG_ID_RE = /^\/v1\/organizations\/[^/]+$/;
const ORG_MEMBERS_RE = /^\/v1\/organizations\/[^/]+\/members$/;
const ORG_MEMBER_ID_RE = /^\/v1\/organizations\/[^/]+\/members\/[^/]+$/;
const ORG_INVITATIONS_ACCEPT_RE = /^\/v1\/organizations\/[^/]+\/invitations\/accept$/;
const ORG_INVITATIONS_RE = /^\/v1\/organizations\/[^/]+\/invitations$/;
const ORG_INVITATION_ID_RE = /^\/v1\/organizations\/[^/]+\/invitations\/[^/]+$/;
const ORG_API_KEYS_RE = /^\/v1\/organizations\/[^/]+\/api-keys$/;
const ORG_API_KEY_ID_RE = /^\/v1\/organizations\/[^/]+\/api-keys\/[^/]+$/;
// keeper-teams KT-1: a teamspace's people. A teamspace is a project, but who
// is in it is a role assignment, which membership-worker owns.
const TEAMSPACE_MEMBERS_RE = /^\/v1\/organizations\/[^/]+\/projects\/prj_[0-9a-f]{32}\/members$/;
const TEAMSPACE_MEMBER_ID_RE = /^\/v1\/organizations\/[^/]+\/projects\/prj_[0-9a-f]{32}\/members\/usr_[0-9a-f]{32}$/;
// KT-4: groups, who is in them, and a group's role in a teamspace.
const GROUP_ROUTES: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/^\/v1\/organizations\/[^/]+\/groups$/, ["GET", "POST"]],
  [/^\/v1\/organizations\/[^/]+\/groups\/grp_[0-9a-f]{32}$/, ["GET", "PATCH", "DELETE"]],
  [/^\/v1\/organizations\/[^/]+\/groups\/grp_[0-9a-f]{32}\/members\/usr_[0-9a-f]{32}$/, ["PUT", "DELETE"]],
  [/^\/v1\/organizations\/[^/]+\/projects\/prj_[0-9a-f]{32}\/groups\/grp_[0-9a-f]{32}$/, ["PUT", "DELETE"]],
];

// KT-6: a workspace's email domains and identity provider; identity-worker's.
const SSO_ROUTES: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/^\/v1\/organizations\/[^/]+\/domains$/, ["GET", "POST"]],
  [/^\/v1\/organizations\/[^/]+\/domains\/dom_[0-9a-f]{32}$/, ["PATCH", "DELETE"]],
  [/^\/v1\/organizations\/[^/]+\/domains\/dom_[0-9a-f]{32}\/verify$/, ["POST"]],
  [/^\/v1\/organizations\/[^/]+\/sso\/connections$/, ["GET", "POST"]],
  [/^\/v1\/organizations\/[^/]+\/sso\/connections\/sso_[0-9a-f]{32}$/, ["GET", "PATCH", "DELETE"]],
];

// KT-7: the tokens its identity provider provisions people with (./scim-facade.ts takes them).
const SCIM_TOKENS_RE = /^\/v1\/organizations\/[^/]+\/scim\/tokens$/;
const SCIM_TOKEN_ID_RE = /^\/v1\/organizations\/[^/]+\/scim\/tokens\/scim_[0-9a-f]{32}$/;

const FORWARDED_HEADERS = [
  "content-type",
  "x-request-id",
  "traceparent",
  "idempotency-key",
];

export function isOrgRoute(pathname: string): boolean {
  return pathname in ORG_ROUTES || ORG_ID_RE.test(pathname) || ORG_MEMBERS_RE.test(pathname) || ORG_MEMBER_ID_RE.test(pathname) || ORG_INVITATIONS_ACCEPT_RE.test(pathname) || ORG_INVITATIONS_RE.test(pathname) || ORG_INVITATION_ID_RE.test(pathname) || ORG_API_KEYS_RE.test(pathname) || ORG_API_KEY_ID_RE.test(pathname) || TEAMSPACE_MEMBERS_RE.test(pathname) || TEAMSPACE_MEMBER_ID_RE.test(pathname) || GROUP_ROUTES.some(([re]) => re.test(pathname)) || SSO_ROUTES.some(([re]) => re.test(pathname)) || SCIM_TOKENS_RE.test(pathname) || SCIM_TOKEN_ID_RE.test(pathname);
}

export async function handleOrgRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  const allowedMethods = ORG_ROUTES[pathname];
  if (allowedMethods && !allowedMethods.includes(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_INVITATIONS_ACCEPT_RE.test(pathname) && request.method !== "POST") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_MEMBERS_RE.test(pathname) && request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_MEMBER_ID_RE.test(pathname) && request.method !== "PATCH" && request.method !== "DELETE") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_INVITATIONS_RE.test(pathname) && request.method !== "POST" && request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_INVITATION_ID_RE.test(pathname) && !ORG_INVITATIONS_ACCEPT_RE.test(pathname) && request.method !== "DELETE") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_API_KEYS_RE.test(pathname) && request.method !== "POST" && request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (ORG_API_KEY_ID_RE.test(pathname) && request.method !== "DELETE") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (TEAMSPACE_MEMBERS_RE.test(pathname) && request.method !== "GET") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  if (TEAMSPACE_MEMBER_ID_RE.test(pathname) && request.method !== "PUT" && request.method !== "DELETE") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  const group = GROUP_ROUTES.find(([re]) => re.test(pathname));
  if (group && !group[1].includes(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  const sso = SSO_ROUTES.find(([re]) => re.test(pathname));
  if (sso && !sso[1].includes(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  const scimToken = SCIM_TOKENS_RE.test(pathname) ? ["GET", "POST"] : SCIM_TOKEN_ID_RE.test(pathname) ? ["DELETE"] : undefined;
  if (scimToken && !scimToken.includes(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  // GET reads an organization; PATCH renames it (KP-6).
  if (ORG_ID_RE.test(pathname) && !ORG_API_KEYS_RE.test(pathname) && !ORG_API_KEY_ID_RE.test(pathname) && request.method !== "GET" && request.method !== "PATCH") {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }

  // The preview takes guesses at a secret, so it has its own, tighter budget
  // and does not spend the caller's `org` one.
  const family = pathname === INVITATION_PREVIEW_PATH ? "invitation" : "org";
  // KU-2: creating a key answers with its secret, once. The replay store keeps
  // answers in KV for a day, so that answer never goes in it. Nor a SCIM token's.
  const idempotency = (ORG_API_KEYS_RE.test(pathname) || SCIM_TOKENS_RE.test(pathname)) && request.method === "POST" ? "off" : "replay";
  return replayOrExecute(request, requestId, env, family, async () => {

    if (!env.IDENTITY_WORKER) {
      return errorResponse(
        "internal_error",
        "Authentication service unavailable",
        503,
        requestId,
      );
    }

    if (!env.MEMBERSHIP_WORKER) {
      return errorResponse(
        "internal_error",
        "Membership service unavailable",
        503,
        requestId,
      );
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
    // An invitation's email links back to the app: tell membership-worker
    // where that is (./app-origin.ts). Set here and only here; a client's own
    // `x-app-origin` is not among the forwarded headers.
    if (ORG_INVITATIONS_RE.test(pathname) && request.method === "POST") {
      const appOrigin = resolveAppOrigin(request, env);
      if (appOrigin) headers.set(APP_ORIGIN_HEADER, appOrigin);
    }
    for (const name of FORWARDED_HEADERS) {
      if (name === "x-request-id") continue;
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const url = new URL(request.url);
    const isIdentityRoute = ORG_API_KEYS_RE.test(pathname) || ORG_API_KEY_ID_RE.test(pathname) || sso !== undefined || scimToken !== undefined;
    const targetWorker = isIdentityRoute ? env.IDENTITY_WORKER! : env.MEMBERSHIP_WORKER!;
    const targetHost = isIdentityRoute ? "https://identity.internal" : "https://membership.internal";
    const target = new URL(pathname + url.search, targetHost);

    const init: RequestInit = {
      method: request.method,
      headers,
    };

    if (request.method === "POST" || request.method === "PATCH" || request.method === "PUT") {
      init.body = request.body;
    }

    try {
      let downstream = await timings.measure("edge_downstream", () => targetWorker.fetch(target.toString(), init));
      // Members by name: membership has authorized and answered; identity
      // says who the users on the page are (./member-names.ts).
      if ((ORG_MEMBERS_RE.test(pathname) || TEAMSPACE_MEMBERS_RE.test(pathname)) && request.method === "GET") {
        const answered = downstream;
        downstream = await timings.measure("edge_names", () => withMemberNames(answered, env.IDENTITY_WORKER!, requestId));
      }
      const res = new Response(downstream.body, {
        status: downstream.status,
        headers: downstream.headers,
      });
      endTotal();
      return withEdgeTimings(res, requestId, "edge.org", timings);
    } catch {
      return errorResponse(
        "internal_error",
        "Membership service unavailable",
        503,
        requestId,
      );
    }
  }, { idempotency });
}
