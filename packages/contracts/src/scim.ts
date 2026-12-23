// keeper-teams KT-7 (design §6): SCIM 2.0 (RFC 7643, RFC 7644), as far as an
// identity provider needs it to look after a workspace's people and groups.
// identity-worker answers Users and membership-worker Groups, so what the
// protocol says the same way for both is here.

/** `scim_<64 hex>`, shown once. Nothing but `/scim/v2` takes one. */
export const SCIM_TOKEN_PREFIX = "scim_";
export const SCIM_TOKEN_RE = /^scim_[0-9a-f]{64}$/;
export const SCIM_CONTENT_TYPE = "application/scim+json";
export const SCIM_PAGE_MAX = 100;
/** The largest body taken: a group of 2,000 people is about 200 KB. */
export const SCIM_BODY_MAX = 1024 * 1024;

export const SCIM_USER = "urn:ietf:params:scim:schemas:core:2.0:User";
export const SCIM_GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group";
const MESSAGES = "urn:ietf:params:scim:api:messages:2.0";

export interface PublicScimToken {
  id: string;
  label: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
}
export interface ListScimTokensResponse {
  tokens: PublicScimToken[];
}
export interface CreateScimTokenRequest {
  label: string;
}
export interface CreateScimTokenResponse {
  token: PublicScimToken & {
    /** Shown this once. */
    secret: string;
  };
}
export interface RevokeScimTokenResponse {
  revoked: true;
}

/**
 * What api-edge sends with a SCIM request it has authenticated, besides
 * `x-internal-caller: api-edge` and the token as the actor (`x-actor-subject-id`
 * is its id, `x-actor-subject-type` is `scim`): the address the provider uses,
 * for `meta.location`.
 */
export const SCIM_BASE_HEADER = "x-scim-base";

/** `POST /v1/internal/scim/resolve`, for api-edge. */
export interface ResolveScimTokenResponse {
  tokenId: string;
  orgId: string;
}

export const SCIM_TOKENS_MAX = 5;
export const SCIM_LABEL_MAX = 80;

/** `POST /v1/internal/membership/members/standing`, for identity-worker: which of these people are members now. */
export interface MembersStandingResponse {
  active: string[];
}
/** `POST /v1/internal/membership/members/remove`, for identity-worker. */
export interface InternalRemoveMemberRequest {
  orgId: string;
  subjectId: string;
  /** The SCIM token that did it. */
  by: string;
  /** Invitations waiting for it are revoked. */
  email?: string;
  /** The `since` of an earlier answer. While they have been out since then, the provider only says again what was done, and an admin's invitation stays. */
  done?: string | null;
  /** The provider deleted them: they leave its groups too. */
  forget?: boolean;
}
/** `last_owner`: they are an owner, the last or not, and stay. `since` marks this time of being out: it is another once somebody has let them in and they are taken out again. */
export type InternalRemoveMemberResponse = { outcome: "removed" | "not_a_member"; since: string } | { outcome: "last_owner" };

export type ScimErrorType = "invalidFilter" | "invalidSyntax" | "invalidPath" | "invalidValue" | "mutability" | "uniqueness" | "tooMany";

/** An answer; the Worker makes a `Response` of it. */
export interface ScimReply {
  body: string | null;
  status: number;
  headers: Record<string, string>;
}

export function scimReply(body: unknown, requestId: string, status = 200, headers: Record<string, string> = {}): ScimReply {
  return { body: body === null ? null : JSON.stringify(body), status, headers: { "content-type": SCIM_CONTENT_TYPE, "cache-control": "no-store", "x-request-id": requestId, ...headers } };
}

export function scimError(requestId: string, status: number, detail: string, scimType?: ScimErrorType): ScimReply {
  return scimReply({ schemas: [`${MESSAGES}:Error`], status: String(status), ...(scimType ? { scimType } : {}), detail }, requestId, status);
}

export function scimList(resources: unknown[], total: number, startIndex: number, requestId: string): ScimReply {
  return scimReply({ schemas: [`${MESSAGES}:ListResponse`], totalResults: total, startIndex, itemsPerPage: resources.length, Resources: resources }, requestId);
}

export interface ScimQuery {
  startIndex: number;
  count: number;
  /** `attribute eq "value"`, the attribute as it is written in `attributes`; null without a filter. */
  filter: { attribute: string; value: string } | null;
}

/** Null when the filter is not one of `attributes` `eq` a string: refuse it, since ignoring it would answer with everybody. */
export function readScimQuery(params: { get(name: string): string | null }, attributes: readonly string[]): ScimQuery | null {
  const number = (name: string, fallback: number, min: number, max: number) => {
    const raw = params.get(name);
    const n = raw === null || raw.trim() === "" ? fallback : Math.trunc(Number(raw));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const page = { startIndex: number("startIndex", 1, 1, 1_000_000), count: number("count", SCIM_PAGE_MAX, 0, SCIM_PAGE_MAX) };
  const text = params.get("filter");
  if (text === null || text.trim() === "") return { ...page, filter: null };
  const equals = readEquals(text);
  const attribute = attributes.find((a) => a.toLowerCase() === equals?.attribute.toLowerCase());
  return equals && attribute ? { ...page, filter: { attribute, value: equals.value } } : null;
}

function readEquals(text: string): { attribute: string; value: string } | null {
  const m = /^\s*([\w.$:-]+)\s+eq\s+("(?:[^"\\]|\\.)*")\s*$/i.exec(text);
  if (!m) return null;
  try {
    return { attribute: m[1]!, value: String(JSON.parse(m[2]!)) };
  } catch {
    return null;
  }
}

export type ScimBody = Record<string, unknown>;

/** The JSON object of a request; null when it is none, or too large. */
export async function readScimBody(request: { headers: { get(name: string): string | null }; text(): Promise<string> }): Promise<ScimBody | null> {
  if (Number(request.headers.get("content-length") ?? 0) > SCIM_BODY_MAX) return null;
  try {
    const text = await request.text();
    if (text.length > SCIM_BODY_MAX) return null;
    const body: unknown = JSON.parse(text);
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as ScimBody) : null;
  } catch {
    return null;
  }
}

/** A field whatever the case of its name: SCIM's attribute names have none. */
export function scimField(body: ScimBody, name: string): unknown {
  const key = Object.keys(body).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : body[key];
}

/** True, false, or another way of saying one: the strings "True" and "False", which Entra ID sends, 1 and 0, or a list of one. Null for anything else. */
export function scimBoolean(given: unknown): boolean | null {
  const one: unknown = Array.isArray(given) && given.length === 1 ? given[0] : given;
  const value = typeof one === "object" && one !== null && !Array.isArray(one) ? scimField(one as ScimBody, "value") : one;
  if (typeof value === "boolean") return value;
  if (value === 0 || value === 1) return value === 1;
  const text = typeof value === "string" ? value.toLowerCase() : "";
  return text === "true" ? true : text === "false" ? false : null;
}

/** The `value`s of a list such as `members`; null when it is not one. */
export function scimValues(value: unknown): string[] | null {
  const list = Array.isArray(value) ? value : [value];
  const ids = list.map((v) => (typeof v === "string" ? v : typeof v === "object" && v !== null ? scimField(v as ScimBody, "value") : undefined));
  return ids.every((v): v is string => typeof v === "string" && v !== "") ? [...new Set(ids)] : null;
}

export interface ScimChange {
  op: "add" | "remove" | "replace";
  /** Lower case, without the core schema's URN. */
  path: string;
  value: unknown;
  /** The one in `members[value eq "…"]`. */
  only: string | null;
}

/** A PATCH's operations, one an attribute; null when it is not a PATCH, or one of them cannot be read. */
export function readScimPatch(body: ScimBody): ScimChange[] | null {
  const { changes, whole } = readScimChanges(body);
  return whole ? changes : null;
}

/** The operations of a PATCH that can be read, and whether that is all of them. */
export function readScimChanges(body: ScimBody): { changes: ScimChange[]; whole: boolean } {
  const operations = scimField(body, "Operations");
  if (!Array.isArray(operations) || operations.length === 0) return { changes: [], whole: false };
  const read = (operations as unknown[]).map(readOperation);
  return { changes: read.flatMap((changes) => changes ?? []), whole: read.every((changes) => changes !== null) };
}

const isObject = (value: unknown): value is ScimBody => typeof value === "object" && value !== null && !Array.isArray(value);
const CORE = /^urn:ietf:params:scim:schemas:core:2\.0:(?:user|group)$/i;

function readOperation(operation: unknown): ScimChange[] | null {
  if (!isObject(operation)) return null;
  const op = String(scimField(operation, "op") ?? "").toLowerCase();
  if (op !== "add" && op !== "remove" && op !== "replace") return null;
  const path = scimField(operation, "path");
  const value = scimField(operation, "value");
  if (path === undefined || path === null || path === "" || (typeof path === "string" && CORE.test(path.trim()))) {
    // Without a path the value holds the attributes, under the schema's name or not.
    if (op === "remove" || !isObject(value)) return null;
    return Object.entries(value)
      .flatMap(([name, v]) => (CORE.test(name.trim()) && isObject(v) ? Object.entries(v) : [[name, v] as const]))
      .map(([name, v]) => ({ op, path: attributeName(name), value: v, only: null }));
  }
  if (typeof path !== "string") return null;
  const filtered = /^([^[\]]+)\[(.+)\]$/.exec(path.trim());
  const equals = filtered ? readEquals(filtered[2]!) : null;
  if (filtered && equals?.attribute.toLowerCase() === "value") return [{ op, path: attributeName(filtered[1]!), value, only: equals.value }];
  // Any other, such as `emails[type eq "work"].value`, is of an attribute Keeper does not keep.
  return [{ op, path: attributeName(path), value, only: null }];
}

function attributeName(name: string): string {
  return name.trim().toLowerCase().replace(/^urn:ietf:params:scim:schemas:core:2\.0:(?:user|group):/, "");
}

export interface ScimCaller {
  /** `org_…`, from the path. */
  orgParam: string;
  /** After `Users/` or `Groups/`; null for the collection. */
  id: string | null;
  tokenId: string;
  base: string;
}

/** A SCIM request as api-edge forwards it; null for any other. */
export function readScimCaller(resource: "Users" | "Groups", url: { pathname: string }, headers: { get(name: string): string | null }): ScimCaller | null {
  const m = /^\/scim\/v2\/([^/]+)\/(Users|Groups)(?:\/([^/]+))?$/.exec(url.pathname);
  const tokenId = headers.get("x-actor-subject-id");
  if (!m || m[2] !== resource || headers.get("x-internal-caller") !== "api-edge" || headers.get("x-actor-subject-type") !== "scim" || !tokenId) return null;
  return { orgParam: m[1]!, id: m[3] ?? null, tokenId, base: headers.get(SCIM_BASE_HEADER) ?? "" };
}

/** Whether `excludedAttributes` or `attributes` leaves `name` out: a provider that only wants to know a group is there does not want its people. */
export function scimLeavesOut(params: { get(name: string): string | null }, name: string): boolean {
  const list = (key: string) => (params.get(key) ?? "").split(",").map((a) => attributeName(a)).filter(Boolean);
  const wanted = list("attributes");
  return list("excludedAttributes").includes(name.toLowerCase()) || (wanted.length > 0 && !wanted.some((a) => a === name.toLowerCase() || a.startsWith(`${name.toLowerCase()}.`)));
}
