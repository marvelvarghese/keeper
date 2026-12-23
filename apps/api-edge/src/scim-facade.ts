// keeper-teams KT-7 (design §6): SCIM 2.0 for a workspace's identity provider.
//
//   /scim/v2/{org}/Users[/{id}]                                   identity-worker
//   /scim/v2/{org}/Groups[/{id}]                                  membership-worker
//   /scim/v2/{org}/ServiceProviderConfig, /ResourceTypes, /Schemas  answered here
//
// The only door a SCIM token (`scim_…`) opens, and nothing else opens it: a
// session, an API key and an agent's token are refused by their shape, before
// anything is asked. resolveActor refuses a SCIM token everywhere else.
// No CORS: a provider's server calls this, never a page. The token is looked
// up on every request, so revoking one stops it at once.

import { SCIM_BASE_HEADER, SCIM_GROUP, SCIM_PAGE_MAX, SCIM_TOKEN_RE, SCIM_USER, scimError, scimList, scimReply, type ResolveScimTokenResponse, type ScimReply } from "@saas/contracts/scim";
import { bearerToken } from "./actor-cache";
import type { Env } from "./env";
import { enforceRateLimit, mergeRateLimitHeaders } from "./rate-limit";

const PATH_RE = /^\/scim\/v2\/(org_[0-9a-f]{32})\/(Users|Groups|ServiceProviderConfig|ResourceTypes|Schemas)(?:\/([^/]+))?$/;
const COLLECTION = ["GET", "POST"];
const ITEM = ["GET", "PUT", "PATCH", "DELETE"];

export const isScimRoute = (pathname: string): boolean => pathname === "/scim" || pathname.startsWith("/scim/");

const respond = (reply: ScimReply) => new Response(reply.body, reply);

export async function handleScimRoute(request: Request, env: Env, requestId: string): Promise<Response> {
  // By address first: what follows costs a look-up, whatever token is made up.
  const byAddress = await enforceRateLimit(request, requestId, env, "scim_ip");
  if (byAddress.kind === "denied") return tooMany(requestId, byAddress.response);

  const unauthorized = () => {
    const response = respond(scimError(requestId, 401, "A SCIM token of this workspace is required"));
    response.headers.set("www-authenticate", "Bearer");
    return response;
  };
  const token = bearerToken(request.headers.get("authorization"));
  if (!token || !SCIM_TOKEN_RE.test(token)) return unauthorized();
  if (!env.IDENTITY_WORKER || !env.MEMBERSHIP_WORKER) return respond(unavailable(requestId));
  const owner = await resolveToken(env, requestId, token);
  if (owner === "down") return respond(unavailable(requestId));
  if (!owner) return unauthorized();

  const url = new URL(request.url);
  const [, org, resource, id] = PATH_RE.exec(url.pathname) ?? [];
  // Another workspace's address reads as one that is not there.
  if (!org || !resource || org !== owner.orgId) return respond(scimError(requestId, 404, "Not found"));

  // Counted now that the token and the workspace are known to be real.
  const limited = await enforceRateLimit(request, requestId, env, "scim");
  if (limited.kind === "denied") return tooMany(requestId, limited.response);

  const base = `${url.origin}/scim/v2/${org}`;
  if (resource !== "Users" && resource !== "Groups") {
    return mergeRateLimitHeaders(respond(request.method === "GET" ? describe(requestId, base, resource, id) : scimError(requestId, 405, "Not supported")), limited.headers);
  }
  if (!(id ? ITEM : COLLECTION).includes(request.method)) return respond(scimError(requestId, 405, "Not supported"));

  const headers = new Headers({
    "x-request-id": requestId,
    "x-internal-caller": "api-edge",
    "x-actor-subject-id": owner.tokenId,
    "x-actor-subject-type": "scim",
    [SCIM_BASE_HEADER]: base,
  });
  for (const name of ["content-type", "content-length", "traceparent"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const [worker, host] = resource === "Users" ? [env.IDENTITY_WORKER, "https://identity.internal"] : [env.MEMBERSHIP_WORKER, "https://membership.internal"];
  try {
    const answer = await worker.fetch(`${host}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      ...(request.method === "GET" || request.method === "DELETE" ? {} : { body: request.body }),
    });
    return mergeRateLimitHeaders(answer, limited.headers);
  } catch {
    return respond(unavailable(requestId));
  }
}

const unavailable = (requestId: string) => scimError(requestId, 503, "Keeper can't answer now. Try again");

/** The limiter's refusal, as SCIM writes one. */
function tooMany(requestId: string, denied: Response): Response {
  const response = respond(scimError(requestId, 429, "Too many requests"));
  denied.headers.forEach((value, name) => {
    if (/^(retry-after|x-ratelimit-)/i.test(name)) response.headers.set(name, value);
  });
  return response;
}

async function resolveToken(env: Env, requestId: string, token: string): Promise<ResolveScimTokenResponse | null | "down"> {
  try {
    const response = await env.IDENTITY_WORKER!.fetch("https://identity.internal/v1/internal/scim/resolve", {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": requestId, "x-internal-caller": "api-edge" },
      body: JSON.stringify({ token }),
    });
    if (response.status === 404) return null;
    const data = response.ok ? ((await response.json()) as { data?: ResolveScimTokenResponse }).data : undefined;
    return data?.orgId && data.tokenId ? data : "down";
  } catch {
    return "down";
  }
}

// ── What this supports, for a provider that asks ────────────────────────────

const CORE = "urn:ietf:params:scim:schemas:core:2.0";
type Attribute = Record<string, unknown>;
const attribute = (name: string, description: string, over: Attribute = {}): Attribute => ({
  name, description, type: "string", multiValued: false, required: false, caseExact: false, mutability: "readWrite", returned: "default", uniqueness: "none", ...over,
});

const SCHEMAS = [
  {
    id: SCIM_USER,
    name: "User",
    description: "A person of the workspace",
    attributes: [
      attribute("userName", "Their email, at a domain the workspace has verified", { required: true, mutability: "immutable", uniqueness: "server" }),
      attribute("displayName", "The name a new account starts with. It is the person's to change", { mutability: "immutable" }),
      attribute("active", "Whether they are a member of the workspace", { type: "boolean" }),
    ],
  },
  {
    id: SCIM_GROUP,
    name: "Group",
    description: "A group of the workspace",
    attributes: [
      attribute("displayName", "The group's name", { required: true, uniqueness: "server" }),
      attribute("members", "The people in it", {
        type: "complex",
        multiValued: true,
        subAttributes: [attribute("value", "The person's id", { mutability: "immutable" })],
      }),
    ],
  },
];

function describe(requestId: string, base: string, resource: string, id: string | undefined): ScimReply {
  const none = () => scimError(requestId, 404, "Not found");
  if (resource === "ServiceProviderConfig") {
    if (id) return none();
    const no = { supported: false };
    return scimReply(
      {
        schemas: [`${CORE}:ServiceProviderConfig`],
        patch: { supported: true },
        bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
        filter: { supported: true, maxResults: SCIM_PAGE_MAX },
        changePassword: no,
        sort: no,
        etag: no,
        authenticationSchemes: [{ type: "oauthbearertoken", name: "SCIM token", description: "A token made in Keeper: Settings, Security, SCIM provisioning", primary: true }],
        meta: { resourceType: "ServiceProviderConfig", location: `${base}/ServiceProviderConfig` },
      },
      requestId,
    );
  }
  const all: Array<Record<string, unknown> & { id: string }> =
    resource === "Schemas"
      ? SCHEMAS.map((s) => ({ schemas: [`${CORE}:Schema`], ...s, meta: { resourceType: "Schema", location: `${base}/Schemas/${s.id}` } }))
      : SCHEMAS.map((s) => ({
          schemas: [`${CORE}:ResourceType`], id: s.name, name: s.name, description: s.description, endpoint: `/${s.name}s`, schema: s.id,
          meta: { resourceType: "ResourceType", location: `${base}/ResourceTypes/${s.name}` },
        }));
  if (!id) return scimList(all, all.length, 1, requestId);
  const one = all.find((r) => r.id === decode(id));
  return one ? scimReply(one, requestId) : none();
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
