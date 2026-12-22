// First-sign-in workspace (KP-2).
//
// Keeper is a multi-member workspace product, so SOLO_MODE is off. A notes
// app still must not greet a new user with a setup step: the first time someone
// signs in they should already be standing in a workspace. This is that hook,
// behind its own switch (FIRST_WORKSPACE) so it says nothing about the Solo
// profile and can be turned off without touching it.
//
// The rule: a user who belongs to NO organization gets one, named
// "<display name or email local part>'s workspace", and becomes its owner.
// Someone who already belongs to an organization, their own or one they were
// invited to, gets nothing; so do later sign-ins.
//
// Like the Solo hook it replaces at the call sites, it is best-effort and never
// fails a login: if membership is unreachable it no-ops, the next sign-in tries
// again, and the console's onboarding flow remains the fallback. It reuses the
// membership contract unchanged: GET /v1/organizations to look, POST
// /v1/organizations to create, with the actor headers api-edge would set.

import type { Env } from "./env.js";
import { SIGN_IN_INTENTS, type SignInIntent } from "@saas/contracts/auth";
import type { SsoRepository } from "@saas/db/identity";
import { ensurePersonalOrg, isSoloMode, type PersonalOrgUser } from "./solo-mode.js";
import { joinableDomain, joinWorkspace } from "./sso/membership.js";

// Signing in to accept an invitation (KP-6).
//
// Somebody who follows an invitation link and signs in for the first time
// belongs to nothing yet, for the few seconds before they accept. Under the
// rule above they would get a workspace of their own on the way to joining
// somebody else's. The app says why the sign-in is happening (`intent:
// "invite"`, on login/complete and on the OAuth start address), and for that
// sign-in alone the FIRST_WORKSPACE step is skipped.
//
// It is a plain enum and it switches off exactly this step: the session, the
// security event and every check of the sign-in are the same with or without
// it, and the Solo profile's personal organization (a different product
// shape, with no invitations) is still provisioned. Sending it when no
// invitation exists gains a person nothing but an account with no workspace
// yet; the next ordinary sign-in gives them one, and the app's "create a
// workspace" screen is there meanwhile.

export type SignInIntentInput =
  | { ok: true; intent: SignInIntent | null }
  | { ok: false };

/**
 * Read an `intent` value off a request. Absent (undefined, null) is no
 * intent; one of SIGN_IN_INTENTS is that intent; anything else is invalid and
 * the caller answers 422 rather than guessing.
 */
export function parseSignInIntent(raw: unknown): SignInIntentInput {
  if (raw === undefined || raw === null) return { ok: true, intent: null };
  if (typeof raw === "string" && (SIGN_IN_INTENTS as readonly string[]).includes(raw)) {
    return { ok: true, intent: raw as SignInIntent };
  }
  return { ok: false };
}

/** Should a user with no organization get a workspace at sign-in? (deploy-time wrangler var) */
export function isFirstWorkspaceEnabled(env: Env): boolean {
  return env.FIRST_WORKSPACE === "true";
}

/** The signed-in user, as the auth service returns it (public id). */
export type FirstWorkspaceUser = PersonalOrgUser;

// Membership's own limits (create-organization.ts): name 1–100, slug 2–63 and
// ^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$.
const NAME_MAX = 100;
const SLUG_MAX = 63;
const NAME_SUFFIX = "'s workspace";
const NAME_FALLBACK = "My workspace";
const SLUG_STEM_FALLBACK = "workspace";
/** Readable part of the slug; short enough that the URL stays tidy. */
const SLUG_STEM_MAX = 40;
/** Characters of the user id that make the everyday slug unique. */
const SLUG_KEY_SHORT = 8;

function displayNameOf(user: FirstWorkspaceUser): string {
  return user.displayName?.trim() ?? "";
}

function emailLocalPartOf(user: FirstWorkspaceUser): string {
  return user.email.split("@")[0]?.trim() ?? "";
}

/** "Ada Lovelace's workspace"; the email local part when there is no display
 *  name; "My workspace" when there is neither. Never longer than membership
 *  allows: a long name is cut, the suffix is kept. */
export function firstWorkspaceName(user: FirstWorkspaceUser): string {
  const owner = displayNameOf(user) || emailLocalPartOf(user);
  if (!owner) return NAME_FALLBACK;
  return owner.slice(0, NAME_MAX - NAME_SUFFIX.length).trimEnd() + NAME_SUFFIX;
}

/** Lowercase ASCII words joined by hyphens; accents are folded ("José" → "jose"). */
function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The part of a public user id that identifies the user: `usr_<hex>` → `<hex>`. */
function userKey(userId: string): string {
  const key = userId
    .toLowerCase()
    .replace(/^usr_/, "")
    .replace(/[^a-z0-9]+/g, "");
  return key || "user";
}

function slugStem(user: FirstWorkspaceUser, max: number): string {
  const stem = slugify(displayNameOf(user)) || slugify(emailLocalPartOf(user)) || SLUG_STEM_FALLBACK;
  return stem.slice(0, max).replace(/-+$/g, "") || SLUG_STEM_FALLBACK.slice(0, max);
}

/**
 * The workspace's slug: the owner's name, then the first characters of their
 * user id — "ada-lovelace-1a2b3c4d". It is derived from the user alone, which
 * is what makes sign-in race-safe: two concurrent sign-ins ask for the same
 * slug, so the second gets a 409 instead of a second workspace.
 */
export function firstWorkspaceSlug(user: FirstWorkspaceUser): string {
  const key = userKey(user.id).slice(0, SLUG_KEY_SHORT);
  return `${slugStem(user, SLUG_STEM_MAX)}-${key}`;
}

/**
 * The slug to use if the everyday one is taken by somebody else's
 * organization: the same name with the WHOLE user id, which no other user can
 * produce. Longer, so it is only the fallback.
 */
export function firstWorkspaceFallbackSlug(user: FirstWorkspaceUser): string {
  const key = userKey(user.id).slice(0, SLUG_MAX - 2);
  return `${slugStem(user, SLUG_MAX - 1 - key.length)}-${key}`;
}

/** How many organizations the user belongs to (0 or "at least one"), or null
 *  when membership did not give a usable answer. */
async function countOrganizations(
  membership: NonNullable<Env["MEMBERSHIP_WORKER"]>,
  headers: Record<string, string>,
): Promise<number | null> {
  const res = await membership.fetch("https://membership.internal/v1/organizations?limit=1", {
    method: "GET",
    headers,
  });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => null)) as
    | { data?: { organizations?: unknown } }
    | null;
  const orgs = body?.data?.organizations;
  return Array.isArray(orgs) ? orgs.length : null;
}

/**
 * Provision whatever organization this instance gives a user at sign-in. The
 * one call both sign-in paths make (email code + OAuth callback). Never throws.
 *
 *   SOLO_MODE on         → the Solo profile's personal organization (unchanged).
 *   FIRST_WORKSPACE on   → a workspace, if the user belongs to none, unless
 *                          this sign-in is to accept an invitation (`intent`).
 *   neither              → nothing; the console's onboarding creates the first.
 */
export async function ensureFirstWorkspace(
  env: Env,
  requestId: string,
  user: FirstWorkspaceUser,
  intent: SignInIntent | null = null,
  sso: SsoRepository | null = null,
): Promise<void> {
  if (isSoloMode(env)) {
    await ensurePersonalOrg(env, requestId, user);
    return;
  }
  if (!isFirstWorkspaceEnabled(env)) return;
  // Here to accept an invitation: the workspace they are joining is theirs.
  if (intent === "invite") return;
  const membership = env.MEMBERSHIP_WORKER;
  if (!membership) return;

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-request-id": requestId,
    "x-actor-subject-id": user.id,
    "x-actor-subject-type": "user",
    "x-actor-email": user.email,
  };
  const create = (slug: string): Promise<Response> =>
    membership.fetch("https://membership.internal/v1/organizations", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: firstWorkspaceName(user), slug }),
    });

  try {
    // Only a user known to belong to nothing gets a workspace. With Solo off a
    // second organization is a real thing an account may own, so an unreadable
    // answer must not be treated as "none": it would mint an extra workspace
    // for someone who already has one.
    if ((await countOrganizations(membership, headers)) !== 0) return;

    // KT-6: their email's domain may have a workspace that takes them in.
    // Without an answer nothing is made: a workspace of their own would be the
    // wrong one, and the next sign-in asks again.
    const domain = sso ? await joinableDomain(sso, user.email) : null;
    if (domain) {
      const joined = await joinWorkspace(env, requestId, { orgId: domain.orgId, subjectId: user.id, email: user.email, role: domain.autoJoinRole, via: "domain" });
      if (!joined || joined.outcome === "joined" || joined.outcome === "member") return;
    }

    const created = await create(firstWorkspaceSlug(user));
    if (created.status !== 409) return;

    // 409 is one of two things. A concurrent sign-in by this same user took the
    // slug first: the workspace exists, and the list now shows it. Or another
    // organization holds the slug: the list is still empty, so ask again with
    // the slug only this user can have.
    if ((await countOrganizations(membership, headers)) !== 0) return;
    await create(firstWorkspaceFallbackSlug(user));
  } catch {
    // Best-effort by design — a provisioning hiccup must not break sign-in.
  }
}
