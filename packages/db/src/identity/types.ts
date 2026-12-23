export type { SqlExecutor, SqlExecutorResult, SqlRow } from "../d1/executor.js";
import type { Uuid } from "../ids/index.js";

export type IdentityRepositoryError =
  | { kind: "not_found" }
  | { kind: "conflict"; entity: string }
  | { kind: "expired" }
  | { kind: "already_consumed" }
  /** KR-13: a code that is not the challenge's; `lastTry` when no more are taken. */
  | { kind: "wrong_code"; lastTry: boolean }
  | { kind: "too_many_tries" }
  | { kind: "address_paused" }
  /** KR-14: the code sent has `length` digits, and this one has another number of them. */
  | { kind: "wrong_length"; length: number }
  /** KR-14: enough codes were asked for, for this address or from this network; room again at `retryAt`. */
  | { kind: "too_many_codes"; scope: "address" | "network"; retryAt: Date }
  | { kind: "internal"; message: string };

export type IdentityResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: IdentityRepositoryError };

export interface User {
  id: string;
  email: string;
  emailLower: string;
  displayName: string | null;
  /** Slug of the org the user last worked in; a soft UI hint (see migration 160). */
  lastOrgSlug: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthIdentity {
  id: string;
  userId: string;
  provider: string;
  subject: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export interface LoginChallenge {
  id: string;
  userId: string;
  method: string;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

export interface Session {
  id: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
  lastSeenAt: Date;
  /** KU-8: what app the person made it for. Null for a sign-in. */
  label: string | null;
}

export interface CreateUserInput {
  id: string;
  email: string;
  emailLower: string;
  displayName?: string | null;
  createdAt: Date;
}

export interface CreateAuthIdentityInput {
  id: string;
  userId: string;
  provider: string;
  subject: string;
  metadata?: Record<string, unknown>;
  createdAt: Date;
}

export interface CreateLoginChallengeInput {
  id: string;
  userId: string;
  method: string;
  codeHash: string;
  /** How many digits the code has; 6 when left out. */
  codeLength?: number;
  /** The client network that asked, which the limits count; null when it isn't known. */
  clientNetwork?: string | null;
  expiresAt: Date;
  createdAt: Date;
}

export interface CreateSessionInput {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
  label?: string | null;
}

export interface SecurityEvent {
  id: string;
  eventType: string;
  outcome: string;
  userId: string | null;
  sessionId: string | null;
  challengeId: string | null;
  requestId: string | null;
  correlationId: string | null;
  ip: string | null;
  userAgent: string | null;
  occurredAt: Date;
  createdAt: Date;
  metadata: Record<string, unknown>;
  redactPaths: string[];
}

export interface CreateSecurityEventInput {
  id: string;
  eventType: string;
  outcome: string;
  userId?: string | null;
  sessionId?: string | null;
  challengeId?: string | null;
  requestId?: string | null;
  correlationId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  occurredAt?: Date;
  metadata?: Record<string, unknown>;
  redactPaths?: string[];
}

// --- Service Principals ---

export interface ServicePrincipal {
  id: string;
  orgId: string;
  projectId: string | null;
  displayName: string;
  description: string | null;
  status: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateServicePrincipalInput {
  id: string;
  orgId: Uuid;
  projectId?: Uuid | null;
  displayName: string;
  description?: string | null;
  createdBy: Uuid;
  createdAt: Date;
}

// --- API Keys ---

export interface ApiKey {
  id: string;
  servicePrincipalId: string;
  orgId: string;
  keyPrefix: string;
  label: string;
  status: string;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  revokedBy: string | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateApiKeyInput {
  id: string;
  servicePrincipalId: string;
  orgId: Uuid;
  keyPrefix: string;
  keyHash: string;
  label?: string;
  expiresAt?: Date | null;
  createdBy: Uuid;
  /** The maker's public id. With it, the key is made only while they are in the workspace, with a role: one who leaves meanwhile leaves none (KT-7). */
  makerSubjectId?: string;
  createdAt: Date;
}

export interface ApiKeyCursorPosition {
  createdAt: string;
  id: string;
}

export interface ApiKeyPageQueryParams {
  orgId: string;
  limit: number;
  cursor: ApiKeyCursorPosition | null;
}

export interface ApiKeyPagedResult {
  items: ApiKey[];
  nextCursor: ApiKeyCursorPosition | null;
}

export interface SecurityEventCursorPosition {
  occurredAt: string;
  id: string;
}

export interface SecurityEventPageQueryParams {
  userId: string;
  limit: number;
  cursor: SecurityEventCursorPosition | null;
}

export interface SecurityEventPagedResult {
  items: SecurityEvent[];
  nextCursor: SecurityEventCursorPosition | null;
}

export interface UpdateUserProfileInput {
  /** Provide to change; omit to leave unchanged (partial update). */
  displayName?: string | null;
  /** Provide to change; omit to leave unchanged (partial update). */
  lastOrgSlug?: string | null;
  updatedAt: Date;
}

export interface IdentityRepository {
  createUser(input: CreateUserInput): Promise<IdentityResult<User>>;
  getUserById(id: string): Promise<IdentityResult<User>>;
  /**
   * The users with these ids, in one query (KP-6). Ids nobody has are simply
   * absent from the result; the order is not the input's.
   */
  getUsersByIds(ids: string[]): Promise<IdentityResult<User[]>>;
  getUserByEmail(emailLower: string): Promise<IdentityResult<User>>;
  updateUserProfile(userId: string, input: UpdateUserProfileInput): Promise<IdentityResult<User>>;

  createAuthIdentity(input: CreateAuthIdentityInput): Promise<IdentityResult<AuthIdentity>>;
  getAuthIdentityByProviderSubject(provider: string, subject: string): Promise<IdentityResult<AuthIdentity>>;

  /**
   * KR-14: the limit on codes sent that this person or network has reached, or
   * null. `createLoginChallenge` decides; this is for asking before anything is made.
   */
  codesRefused(who: { userId: string | null; clientNetwork: string | null }, now: Date): Promise<IdentityResult<{ scope: "address" | "network"; retryAt: Date } | null>>;
  /** KR-14: refuses with `too_many_codes` once the address or the network has asked for enough. */
  createLoginChallenge(input: CreateLoginChallengeInput): Promise<IdentityResult<LoginChallenge>>;
  getLoginChallengeById(id: string): Promise<IdentityResult<LoginChallenge>>;
  /** Whether the user's email codes are paused after too many wrong tries (KR-13). */
  loginPaused(userId: string, now: Date): Promise<IdentityResult<boolean>>;
  /** KR-14: a code of another length than was sent is refused without counting as a try. */
  consumeLoginChallenge(id: string, codeHash: string, consumedAt: Date, codeLength?: number): Promise<IdentityResult<LoginChallenge>>;

  createSession(input: CreateSessionInput): Promise<IdentityResult<Session>>;
  getSessionByTokenHash(tokenHash: string): Promise<IdentityResult<Session>>;
  /**
   * Session lookup folded with its user fetch into a single JOIN (PERF12d), so a
   * bearer-cache miss costs one DB round-trip instead of two. Same filters and
   * `not_found`/`expired` semantics as `getSessionByTokenHash`.
   */
  getSessionWithUserByTokenHash(tokenHash: string): Promise<IdentityResult<{ session: Session; user: User }>>;
  revokeSession(id: string, revokedAt: Date): Promise<IdentityResult<Session>>;
  /** KU-8: a person's live delegated sessions, newest first. */
  listDelegatedSessions(userId: string, at: Date): Promise<IdentityResult<Session[]>>;
  /** KU-8: revoke one of them. Another person's, or a sign-in, is not found. */
  revokeDelegatedSession(userId: string, id: string, at: Date): Promise<IdentityResult<Session>>;
  /** KU-8: "Last used" of a delegated session. */
  touchSession(id: string, at: Date): Promise<IdentityResult<void>>;

  recordSecurityEvent(input: CreateSecurityEventInput): Promise<IdentityResult<SecurityEvent>>;
  querySecurityEventsByUser(params: SecurityEventPageQueryParams): Promise<IdentityResult<SecurityEventPagedResult>>;

  // Service Principals
  createServicePrincipal(input: CreateServicePrincipalInput): Promise<IdentityResult<ServicePrincipal>>;
  getServicePrincipalById(id: string): Promise<IdentityResult<ServicePrincipal>>;
  listServicePrincipalsByOrg(orgId: string): Promise<IdentityResult<ServicePrincipal[]>>;

  // API Keys
  createApiKey(input: CreateApiKeyInput): Promise<IdentityResult<ApiKey>>;
  getApiKeyByKeyHash(keyHash: string): Promise<IdentityResult<ApiKey>>;
  listApiKeysByOrg(params: ApiKeyPageQueryParams): Promise<IdentityResult<ApiKeyPagedResult>>;
  /** Record a use, at most once a minute (KU-2). */
  touchApiKeyLastUsed(id: string, at: Date): Promise<IdentityResult<void>>;
  revokeApiKey(id: string, revokedBy: Uuid, revokedAt: Date): Promise<IdentityResult<ApiKey>>;
}
