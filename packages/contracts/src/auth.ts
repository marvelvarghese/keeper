// Auth contract types for the identity-worker API surface.

/** KR-14: how many digits a sign-in code may have. Anything that takes a code takes both. */
export const SIGN_IN_CODE_LENGTHS = [6, 8] as const;
export type SignInCodeLength = (typeof SIGN_IN_CODE_LENGTHS)[number];

/** KR-14: internal, from api-edge to identity-worker: an IPv4 address or an IPv6 /64. */
export const CLIENT_NETWORK_HEADER = "x-client-network";

export interface LoginStartRequest {
  email: string;
}

/**
 * Why somebody is signing in, when the app knows. `invite`: they followed an
 * invitation link, so a first sign-in must not also make them a workspace of
 * their own. It changes nothing else about the sign-in.
 */
export const SIGN_IN_INTENTS = ["invite"] as const;
export type SignInIntent = (typeof SIGN_IN_INTENTS)[number];

export interface LoginCompleteRequest {
  challengeId: string;
  code: string;
  intent?: SignInIntent;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string | null;
  /**
   * Slug of the org the user last worked in — a cross-device default-landing
   * hint. Optional: only the profile/session read populates it.
   */
  lastOrgSlug?: string | null;
}

export interface LoginStartResponse {
  challengeId: string;
  expiresAt: string;
  delivery: {
    mode: "local_debug" | "email";
    emailHint: string;
    /** How many digits the code has. An API from before KR-14 leaves it out and sends six. */
    codeLength?: SignInCodeLength;
    code?: string;
  };
}

export interface LoginCompleteResponse {
  token: string;
  tokenType: "bearer";
  expiresAt: string;
  user: AuthUser;
}

export interface SessionResponse {
  session: {
    id: string;
    expiresAt: string;
    createdAt: string;
  };
  user: AuthUser;
}

// KU-8: a session a signed-in person makes for an app of theirs, such as the
// web clipper. It is labelled, lasts 90 days, is listed and revoked under
// Connected apps, and may do only what `isDelegatedRoute` says.

export const DELEGATED_LABEL_MAX = 60;
export const DELEGATED_SESSION_DAYS = 90;

export interface DelegateSessionRequest {
  label: string;
}

/** The token is in this answer only. */
export interface DelegateSessionResponse {
  token: string;
  session: PublicDelegatedSession;
}

export interface PublicDelegatedSession {
  /** `ses_<hex>`. */
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
}

export interface DelegatedSessionsResponse {
  sessions: PublicDelegatedSession[];
}

/**
 * What a delegated session may ask the API for: the person's workspaces, the
 * titles of pages to save under, and to make a page. Nothing else, so a token
 * taken from a browser extension reads no page, changes none, and can make no
 * key or agent that would outlive it.
 */
export function isDelegatedRoute(method: string, pathname: string): boolean {
  if (method === "GET" && pathname === "/v1/organizations") return true;
  return (method === "GET" || method === "POST") && /^\/v1\/organizations\/[^/]+\/pages$/.test(pathname);
}

export interface LogoutResponse {
  success: true;
}

// Actor context returned by bearer resolution.
// Backward-compatible: user-session flows return actorType "user";
// API-key flows return actorType "service_principal".
export interface ActorContext {
  actorType: "user" | "service_principal";
  actorId: string;
  orgId?: string;
  projectId?: string | null;
  displayName?: string | null;
  email?: string | null;
}

// Extended session response with optional actor context.
// When `actor` is absent, the caller should infer actorType "user"
// from the existing `user` field for backward compatibility.
export interface BearerResolutionResponse {
  actor: ActorContext;
  session?: {
    id: string;
    expiresAt: string;
    createdAt: string;
    /** KU-8: only for a delegated session. */
    delegated?: true;
  };
  user?: AuthUser;
}

// OAuth sign-in contracts.
//
// The `start` and `callback` routes are browser-redirect flows (not JSON
// endpoints), so they have no request/response body contract. The only JSON
// surface is the provider list, which lets the console render a sign-in button
// only for providers that are fully configured server-side.

export interface OAuthProviderInfo {
  /** Stable provider id used in the route path, e.g. "github". */
  id: string;
  /** Human-readable label for the sign-in button, e.g. "GitHub". */
  displayName: string;
}

export interface OAuthProvidersResponse {
  providers: OAuthProviderInfo[];
}

// Profile route contracts (self-scoped, user-session only)

export interface ProfileResponse {
  user: AuthUser;
}

export interface UpdateProfileRequest {
  /** Omit to leave unchanged (partial update). */
  displayName?: string | null;
  /** Omit to leave unchanged (partial update). */
  lastOrgSlug?: string | null;
}

// Internal: who a set of user ids are (KP-6). identity-worker answers this
// over the service binding only, to api-edge, which uses it to name the
// members membership-worker has already authorized the caller to list. It is
// not routed by the edge.

/** The most ids one lookup takes: one page of a members list. */
export const INTERNAL_USERS_LOOKUP_MAX = 100;

export interface InternalUsersLookupRequest {
  /** Public user ids (`usr_<hex>`). Anything else names no user. */
  userIds: string[];
}

export interface InternalUserSummary {
  id: string;
  email: string;
  displayName: string | null;
}

export interface InternalUsersLookupResponse {
  /** The users that exist, in no particular order. */
  users: InternalUserSummary[];
}

export interface ApiSuccessEnvelope<T> {
  data: T;
  meta: {
    requestId: string;
    cursor: string | null;
  };
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    requestId: string;
  };
}
