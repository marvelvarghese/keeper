// keeper-teams KT-7 (design §6): the people an identity provider provisions.
//
//   GET/POST              /scim/v2/{org}/Users
//   GET/PUT/PATCH/DELETE  /scim/v2/{org}/Users/{usr}
//
// Only from api-edge, which has checked the token and that it is this
// workspace's. SCIM sees the people it provisioned, not everyone else in the
// workspace, and speaks only for emails at a domain the workspace has
// verified: an account is a person's, in every workspace they are in.
//
// `active` is not kept: it is whether they are a member of the workspace.
// Turning it off takes them out, as an admin would, and ends their sessions,
// everywhere they are signed in, since the directory says they are gone from
// where their email is. Their other workspaces stay theirs, behind a new sign-in.
// A request that turns somebody off does that whatever else it asks for: what
// Keeper would refuse of the rest is left as it was, not a reason to keep them.

import {
  readScimBody, readScimCaller, readScimChanges, readScimQuery, SCIM_USER, scimBoolean, scimError, scimField, scimList, scimReply,
  type InternalRemoveMemberRequest, type InternalRemoveMemberResponse, type MembersStandingResponse, type ScimBody, type ScimCaller, type ScimReply,
} from "@saas/contracts/scim";
import { createSqlExecutor } from "@saas/db/d1";
import { EVENT_PARAMS, eventWithAuditStatements } from "@saas/db/events";
import {
  createIdentityRepository, createScimRepository, createSsoRepository,
  type DomainSignIn, type IdentityRepository, type RecordSsoChange, type ScimRepository, type ScimUser, type SsoRepository, type User,
} from "@saas/db/identity";
import type { Uuid } from "@saas/db/ids";
import type { Env } from "../env.js";
import { notFound as noRoute } from "../http.js";
import { generateAuthIdentityId, generateUserId, parseOrgPublicId, parseUserPublicId, userPublicId } from "../ids.js";
import { domainOf } from "../sso/domains.js";
import { liveDomain } from "../sso/live-domain.js";
import { joinWorkspace } from "../sso/membership.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_MAX = 254;
const NAME_MAX = 100;
const EXTERNAL_ID_MAX = 256;

export const isScimUsersPath = (pathname: string): boolean => /^\/scim\/v2\/[^/]+\/Users(?:\/[^/]+)?$/.test(pathname);

interface Ctx extends ScimCaller {
  env: Env;
  requestId: string;
  orgId: Uuid;
  scim: ScimRepository;
  sso: SsoRepository;
  identity: IdentityRepository;
  params: URLSearchParams;
  /** Domains looked up in this request, and whether each is the workspace's. */
  ours: Map<string, Promise<DomainSignIn | null>>;
}

/** Thrown with the reply when something this depends on does not answer. */
class Refusal extends Error {
  constructor(readonly reply: ScimReply) {
    super("refused");
  }
}
const unavailable = (requestId: string) => scimError(requestId, 503, "Keeper can't answer now. Try again");
const missing = (requestId: string) => scimError(requestId, 404, "No such user");
const notAllowed = (requestId: string) => scimError(requestId, 405, "Not supported");
const badBody = (requestId: string) => scimError(requestId, 400, "The request is not a SCIM resource, or is too large", "invalidSyntax");

function must<T>(ctx: { requestId: string }, result: { ok: true; value: T } | { ok: false }): T {
  if (!result.ok) throw new Refusal(unavailable(ctx.requestId));
  return result.value;
}

export async function handleScimUsers(request: Request, env: Env, requestId: string): Promise<Response> {
  const url = new URL(request.url);
  const caller = readScimCaller("Users", url, request.headers);
  if (!caller) return noRoute(requestId, url.pathname);
  const respond = (reply: ScimReply) => new Response(reply.body, reply);
  const orgId = parseOrgPublicId(caller.orgParam);
  if (!orgId) return respond(missing(requestId));
  if (!env.PLATFORM_DB || !env.MEMBERSHIP_WORKER) return respond(unavailable(requestId));
  const executor = createSqlExecutor(env.PLATFORM_DB);
  const ctx: Ctx = {
    ...caller, env, requestId, orgId, params: url.searchParams, ours: new Map(),
    scim: createScimRepository(executor), sso: createSsoRepository(executor), identity: createIdentityRepository(executor),
  };
  try {
    return respond(await answer(ctx, request));
  } catch (err) {
    return respond(err instanceof Refusal ? err.reply : scimError(requestId, 500, "Something went wrong. Try again"));
  } finally {
    await executor.dispose();
  }
}

async function answer(ctx: Ctx, request: Request): Promise<ScimReply> {
  const { method } = request;
  if (!ctx.id) {
    if (method === "GET") return list(ctx);
    return method === "POST" ? create(ctx, await readScimBody(request)) : notAllowed(ctx.requestId);
  }
  const userId = parseUserPublicId(ctx.id);
  const user = userId ? must(ctx, await ctx.scim.getUser(ctx.orgId, userId)) : null;
  if (!user) return missing(ctx.requestId);
  switch (method) {
    case "GET":
      return show(ctx, user);
    case "PUT":
      return replace(ctx, user, await readScimBody(request));
    case "PATCH":
      return patch(ctx, user, await readScimBody(request));
    case "DELETE": {
      const no = await deactivate(ctx, user, true);
      if (no) return no;
      must(ctx, await ctx.scim.removeUser(ctx.orgId, user.userId));
      return scimReply(null, ctx.requestId, 204);
    }
    default:
      return notAllowed(ctx.requestId);
  }
}

// ── Reading ─────────────────────────────────────────────────────────────────

async function membership<T>(ctx: Ctx, path: string, body: Record<string, unknown>): Promise<T> {
  try {
    const response = await ctx.env.MEMBERSHIP_WORKER!.fetch(`http://membership-worker/v1/internal/membership/members/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": ctx.requestId, "x-internal-caller": "identity-worker" },
      body: JSON.stringify({ orgId: ctx.orgId, ...body }),
    });
    const data = response.ok ? ((await response.json()) as { data?: T }).data : undefined;
    if (data) return data;
  } catch {
    /* below */
  }
  throw new Refusal(unavailable(ctx.requestId));
}

async function activeAmong(ctx: Ctx, users: readonly ScimUser[]): Promise<Set<string>> {
  if (users.length === 0) return new Set();
  const { active } = await membership<MembersStandingResponse>(ctx, "standing", { subjectIds: users.map((u) => userPublicId(u.userId)) });
  return new Set(active);
}

async function resource(ctx: Ctx, user: ScimUser, active: boolean): Promise<Record<string, unknown>> {
  const id = userPublicId(user.userId);
  // The name is the person's as it is now. A workspace they are no longer in, nor at a domain of, has no business with it.
  const displayName = user.displayName && (active || (await ownDomain(ctx, user.email))) ? user.displayName : null;
  return {
    schemas: [SCIM_USER],
    id,
    ...(user.externalId ? { externalId: user.externalId } : {}),
    userName: user.email,
    ...(displayName ? { displayName, name: { formatted: displayName } } : {}),
    emails: [{ value: user.email, type: "work", primary: true }],
    active,
    meta: { resourceType: "User", created: user.createdAt.toISOString(), lastModified: user.updatedAt.toISOString(), location: `${ctx.base}/Users/${id}` },
  };
}

async function show(ctx: Ctx, user: ScimUser, status = 200): Promise<ScimReply> {
  const id = userPublicId(user.userId);
  const active = (await activeAmong(ctx, [user])).has(id);
  return scimReply(await resource(ctx, user, active), ctx.requestId, status, status === 201 ? { location: `${ctx.base}/Users/${id}` } : {});
}

async function showAgain(ctx: Ctx, userId: string, status = 200): Promise<ScimReply> {
  const user = must(ctx, await ctx.scim.getUser(ctx.orgId, userId));
  return user ? show(ctx, user, status) : missing(ctx.requestId);
}

async function list(ctx: Ctx): Promise<ScimReply> {
  const query = readScimQuery(ctx.params, ["userName", "externalId", "id"]);
  if (!query) return scimError(ctx.requestId, 400, "Only userName, externalId or id eq \"…\" is supported", "invalidFilter");
  const { filter } = query;
  let found: { users: ScimUser[]; total: number };
  if (filter?.attribute === "id") {
    const userId = parseUserPublicId(filter.value);
    const user = userId ? must(ctx, await ctx.scim.getUser(ctx.orgId, userId)) : null;
    found = { users: user && query.count > 0 && query.startIndex === 1 ? [user] : [], total: user ? 1 : 0 };
  } else {
    const by = filter ? { by: filter.attribute === "userName" ? ("email" as const) : ("externalId" as const), value: filter.value } : null;
    found = must(ctx, await ctx.scim.listUsers(ctx.orgId, by, query.startIndex - 1, query.count));
  }
  const active = await activeAmong(ctx, found.users);
  return scimList(await Promise.all(found.users.map((u) => resource(ctx, u, active.has(userPublicId(u.userId))))), found.total, query.startIndex, ctx.requestId);
}

// ── What a request says ─────────────────────────────────────────────────────

/** Undefined when it is not one; null when there is none. */
function readExternalId(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  return typeof value === "string" && value.length <= EXTERNAL_ID_MAX ? value : undefined;
}
const badExternalId = (ctx: Ctx) => scimError(ctx.requestId, 400, `externalId must be at most ${EXTERNAL_ID_MAX} characters`, "invalidValue");
const takenExternalId = (ctx: Ctx) => scimError(ctx.requestId, 409, "Another user has this externalId", "uniqueness");
const badActive = (ctx: Ctx) => scimError(ctx.requestId, 400, "active must be true or false", "invalidValue");

/** The name a new account starts with. It is the person's from then on. */
function readName(body: ScimBody): string | null {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const parts = scimField(body, "name");
  const name = typeof parts === "object" && parts !== null && !Array.isArray(parts) ? (parts as ScimBody) : {};
  const full = [scimField(name, "givenName"), scimField(name, "familyName")].map(text).filter(Boolean).join(" ");
  return (text(scimField(body, "displayName")) || text(scimField(name, "formatted")) || full).slice(0, NAME_MAX) || null;
}

const sameEmail = (value: unknown, user: ScimUser) => typeof value === "string" && value.trim().toLowerCase() === user.email.toLowerCase();
const fixedUserName = (ctx: Ctx) => scimError(ctx.requestId, 400, "userName can't be changed: the account is this email's. Provision the new address as a new user", "mutability");

/** The workspace's verified domain that this email is at; null when it has none. */
async function ownDomain(ctx: Ctx, email: string): Promise<DomainSignIn | null> {
  const name = domainOf(email);
  if (!name) return null;
  const known = ctx.ours.get(name) ?? liveDomain(ctx.sso, name).then((found) => (found?.domain.orgId === ctx.orgId ? found : null));
  ctx.ours.set(name, known);
  return known;
}
const notOurs = (ctx: Ctx) => scimError(ctx.requestId, 400, "userName must be an email at a domain this workspace has verified in Settings, Security", "invalidValue");

// ── Changing ────────────────────────────────────────────────────────────────

async function create(ctx: Ctx, body: ScimBody | null): Promise<ScimReply> {
  if (!body) return badBody(ctx.requestId);
  const given = scimField(body, "userName");
  const email = typeof given === "string" ? given.trim() : "";
  if (!EMAIL_RE.test(email) || email.length > EMAIL_MAX || !(await ownDomain(ctx, email))) return notOurs(ctx);
  const externalId = readExternalId(scimField(body, "externalId"));
  if (externalId === undefined) return badExternalId(ctx);
  const wants = scimField(body, "active");
  const active = wants === undefined || wants === null ? true : scimBoolean(wants);
  if (active === null) return badActive(ctx);

  const taken = must(ctx, await ctx.scim.listUsers(ctx.orgId, { by: "email", value: email }, 0, 1));
  if (taken.total > 0) return scimError(ctx.requestId, 409, "This user is provisioned already", "uniqueness");
  if (externalId && must(ctx, await ctx.scim.listUsers(ctx.orgId, { by: "externalId", value: externalId }, 0, 1)).total > 0) return takenExternalId(ctx);

  const account = await accountOf(ctx, email, readName(body));
  // Joining comes first: a try that fails between the two is made whole by the next one.
  // So does leaving, and being signed out: once they are provisioned this is not asked again.
  let record: RecordSsoChange | null;
  let offSince: string | null = null;
  if (active) {
    const joined = await activate(ctx, account);
    if (typeof joined !== "string") return joined;
    // Joining has an entry of its own. This one is for somebody here before.
    record = joined === "member" ? recordPerson(ctx, account.id, "scim.user.linked", "membership", "The identity provider manages a member of the workspace from now on") : null;
  } else {
    const left = await leave(ctx, { subjectId: userPublicId(account.id), email: account.email });
    if (left.outcome === "last_owner") return anOwner(ctx);
    offSince = left.since;
    await signOut(ctx, account.id, offSince);
    record = recordPerson(ctx, account.id, "scim.user.added", "membership", "Added a person who is turned off at the identity provider");
  }
  const added = must(ctx, await ctx.scim.addUser({ orgId: ctx.orgId, userId: account.id, externalId, offSince, at: new Date(), record }));
  if (!added) return scimError(ctx.requestId, 409, "This user is provisioned already", "uniqueness");
  return showAgain(ctx, account.id, 201);
}

/** The account with this email, made when there is none. */
async function accountOf(ctx: Ctx, email: string, displayName: string | null): Promise<User> {
  const emailLower = email.toLowerCase();
  const known = await ctx.identity.getUserByEmail(emailLower);
  if (known.ok) return known.value;
  if (known.error.kind !== "not_found") throw new Refusal(unavailable(ctx.requestId));
  const at = new Date();
  const made = await ctx.identity.createUser({ id: generateUserId(), email, emailLower, displayName, createdAt: at });
  if (!made.ok) return must(ctx, await ctx.identity.getUserByEmail(emailLower));
  await ctx.identity.createAuthIdentity({ id: generateAuthIdentityId(), userId: made.value.id, provider: "email", subject: emailLower, createdAt: at });
  return made.value;
}

function recordPerson(ctx: Ctx, userId: string, type: string, category: "membership" | "security", description: string): RecordSsoChange {
  const subjectId = userPublicId(userId);
  const event = {
    id: crypto.randomUUID(), type, version: 1, source: "identity-worker", occurredAt: new Date(),
    actorType: "scim", actorId: ctx.tokenId, orgId: ctx.orgId, subjectKind: "user", subjectId, requestId: ctx.requestId,
    payload: { orgId: ctx.orgParam, subjectId },
  };
  return (only) => eventWithAuditStatements({ event, audit: { id: crypto.randomUUID(), category, description } }, only(EVENT_PARAMS + 1));
}

/** Makes them a member, or says why not. */
async function activate(ctx: Ctx, account: { id: string; email: string }): Promise<"joined" | "member" | ScimReply> {
  const domain = await ownDomain(ctx, account.email);
  if (!domain) return notOurs(ctx);
  const joined = await joinWorkspace(ctx.env, ctx.requestId, {
    orgId: ctx.orgId, subjectId: userPublicId(account.id), email: account.email,
    role: domain.connection?.defaultRole ?? domain.domain.autoJoinRole, via: "scim", by: ctx.tokenId,
  });
  if (!joined) return unavailable(ctx.requestId);
  if (joined.outcome === "full") return scimError(ctx.requestId, 403, "The workspace has as many members as its plan allows");
  if (joined.outcome !== "joined" && joined.outcome !== "member") return unavailable(ctx.requestId);
  return joined.outcome;
}

const anOwner = (ctx: Ctx) => scimError(ctx.requestId, 409, "This person is an owner of the workspace, and SCIM can't remove an owner. An owner has to change their role first, and a workspace keeps at least one owner");

async function leave(ctx: Ctx, who: Omit<InternalRemoveMemberRequest, "orgId" | "by">): Promise<InternalRemoveMemberResponse> {
  return membership<InternalRemoveMemberResponse>(ctx, "remove", { ...who, by: ctx.tokenId });
}

/** Ends every session of theirs, with an entry when there was one. */
async function signOut(ctx: Ctx, userId: string, since: string): Promise<void> {
  must(ctx, await ctx.scim.signOut(ctx.orgId, userId, since, new Date(), recordPerson(ctx, userId, "scim.user.signed_out", "security", "Signed a person out everywhere")));
}

/** Takes them out of the workspace and signs them out. Null when it is done. `forget`: the provider deleted them. */
async function deactivate(ctx: Ctx, user: ScimUser, forget = false): Promise<ScimReply | null> {
  const subjectId = userPublicId(user.userId);
  const left = await leave(ctx, { subjectId, email: user.email, done: user.offSince, ...(forget ? { forget } : {}) });
  if (left.outcome === "last_owner") return anOwner(ctx);
  // First, so that a try which fails after this leaves alone an invitation sent before the next.
  if (user.offSince !== left.since) must(ctx, await ctx.scim.setOff(ctx.orgId, user.userId, left.since));
  // A provider says it again on every sync: once is enough. A try that failed here is made whole by the next,
  // and somebody let back in since, by whoever it was, is turned off anew.
  // The account is theirs in every workspace. This one speaks for it only while their email is at its domain.
  if (user.signedOutSince !== left.since && (await ownDomain(ctx, user.email))) await signOut(ctx, user.userId, left.since);
  return null;
}

interface Wanted {
  active: boolean | null;
  /** Undefined: leave it. */
  externalId: string | null | undefined;
  /** Why the rest of the request cannot be done; null when it can. */
  no: ScimReply | null;
}

async function apply(ctx: Ctx, user: ScimUser, { active, externalId, no }: Wanted): Promise<ScimReply> {
  const rename = async () => externalId === undefined || externalId === user.externalId || must(ctx, await ctx.scim.setExternalId(ctx.orgId, user.userId, externalId, new Date()));
  if (active === false) {
    const kept = await deactivate(ctx, user);
    if (kept) return kept;
    await rename();
    return showAgain(ctx, user.userId);
  }
  if (no) return no;
  if (!(await rename())) return takenExternalId(ctx);
  if (active === true && !(await activeAmong(ctx, [user])).has(userPublicId(user.userId))) {
    const joined = await activate(ctx, { id: user.userId, email: user.email });
    if (typeof joined !== "string") return joined;
  }
  return showAgain(ctx, user.userId);
}

/** PUT. What the body leaves out stays: a provider that means to turn somebody off says so. */
async function replace(ctx: Ctx, user: ScimUser, body: ScimBody | null): Promise<ScimReply> {
  if (!body) return badBody(ctx.requestId);
  const wants = scimField(body, "active");
  const active = wants === undefined || wants === null ? null : scimBoolean(wants);
  if (active === null && wants !== undefined && wants !== null) return badActive(ctx);
  const given = scimField(body, "externalId");
  const externalId = readExternalId(given);
  const no = !sameEmail(scimField(body, "userName"), user) ? fixedUserName(ctx) : externalId === undefined ? badExternalId(ctx) : null;
  return apply(ctx, user, { active, externalId: given === undefined ? undefined : externalId, no });
}

async function patch(ctx: Ctx, user: ScimUser, body: ScimBody | null): Promise<ScimReply> {
  if (!body) return badBody(ctx.requestId);
  const { changes, whole } = readScimChanges(body);
  const wanted: Wanted = { active: null, externalId: undefined, no: whole ? null : badBody(ctx.requestId) };
  for (const { op, path, value } of changes) {
    if (path === "active") {
      const active = op === "remove" ? null : scimBoolean(value);
      if (active === null) wanted.no ??= badActive(ctx);
      else wanted.active = active;
    } else if (path === "externalid") {
      wanted.externalId = op === "remove" ? null : readExternalId(value);
      if (wanted.externalId === undefined) wanted.no ??= badExternalId(ctx);
    } else if (path === "username") {
      if (op === "remove" || !sameEmail(value, user)) wanted.no ??= fixedUserName(ctx);
    }
    // Names and the rest are the person's own to change, in every workspace they are in.
  }
  if (!whole) wanted.externalId = undefined;
  return apply(ctx, user, wanted);
}
