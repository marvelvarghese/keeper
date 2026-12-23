import type { IdentityRepository, IdentityResult, Session, User } from "@saas/db/identity";
import { DELEGATED_SESSION_DAYS, type SignInCodeLength } from "@saas/contracts/auth";
import { hashSha256 } from "../crypto.js";
import {
  generateUserId,
  generateSessionId,
  generateChallengeId,
  generateAuthIdentityId,
  generateSecurityEventId,
  generateCode,
  generateTokenSecret,
  buildSessionToken,
  parseSessionToken,
  userPublicId,
  sessionPublicId,
  challengePublicId,
  parseChallengePublicId,
  parseUserPublicId,
  parseSessionPublicId,
} from "../ids.js";

export interface RequestContext {
  requestId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  /** KR-14: the client network api-edge saw, which the limit on codes sent counts. */
  clientNetwork?: string | null;
}

export interface AuthServiceDeps {
  repo: IdentityRepository;
  now: () => Date;
  ctx?: RequestContext;
  /**
   * KT-6: whether the account with this email may sign in this way. Asked once
   * the person has proved who they are and before they get a session; when it
   * throws, nobody is signed in.
   */
  permit?: (email: string) => Promise<boolean>;
  /**
   * KU-8: whether the account with this email must sign in through a provider.
   * A session it makes for an app then lasts no longer than its own sign-in,
   * so that the provider is asked as often as without one.
   */
  ssoRequired?: (email: string) => Promise<boolean>;
  /** KR-14: how many digits a new code has; 6 when left out. */
  codeLength?: SignInCodeLength;
}

export interface StartLoginResult {
  challengeId: string;
  expiresAt: Date;
  emailHint: string;
  rawCode: string;
  codeLength: SignInCodeLength;
}

export interface StartLoginError {
  error: "sign_in_paused" | "too_many_codes" | "internal_error";
  message: string;
  /** With `too_many_codes`: seconds until another may be asked for. */
  retryAfterSeconds?: number;
}

export interface CompleteLoginResult {
  token: string;
  expiresAt: Date;
  user: { id: string; email: string; displayName: string | null };
}

export interface CompleteLoginError {
  error: "not_found" | "precondition_failed" | "wrong_code_length" | "email_not_permitted" | "internal_error";
  message: string;
}

export interface LoginWithOAuthInput {
  /** Provider id (e.g. "github"). */
  provider: string;
  /** Stable, provider-scoped subject id. */
  subject: string;
  /** Email reported by the provider, if any. */
  email: string | null;
  /** Whether the provider asserts the email is verified (gates account linking). */
  emailVerified: boolean;
  /** Display name reported by the provider, if any. */
  displayName: string | null;
}

export interface LoginWithOAuthResult {
  token: string;
  expiresAt: Date;
  user: { id: string; email: string; displayName: string | null };
}

export interface LoginWithOAuthError {
  error: "email_required" | "email_unverified" | "email_not_permitted" | "internal_error";
  message: string;
}

export interface GetSessionResult {
  session: { id: string; expiresAt: Date; createdAt: Date; label: string | null };
  user: { id: string; email: string; displayName: string | null; lastOrgSlug: string | null };
  lastSeenAt: Date;
}

export interface GetSessionError {
  error: "unauthenticated";
  message: string;
}

export interface LogoutError {
  error: "unauthenticated" | "internal_error";
  message: string;
}

export interface ResolveBearerResult {
  actorType: "user" | "service_principal";
  actorId: string;
  orgId?: string;
  projectId?: string | null;
  displayName?: string | null;
  email?: string | null;
  session?: { id: string; expiresAt: Date; createdAt: Date; label: string | null };
  user?: { id: string; email: string; displayName: string | null };
}

export interface ResolveBearerError {
  error: "unauthenticated";
  message: string;
}

export interface UpdateProfileResult {
  user: { id: string; email: string; displayName: string | null; lastOrgSlug: string | null };
}

export interface UpdateProfileError {
  error: "unauthenticated" | "forbidden" | "validation_failed" | "internal_error";
  message: string;
  details?: Record<string, unknown>;
}

const WRONG_CODE = { error: "not_found" as const, message: "That code isn't right. Check it and try again." };
/** KR-13: one answer for every code that is no use any more, whatever the reason. */
const CODE_IS_DEAD = {
  error: "precondition_failed" as const,
  message: "That code has expired or can't be used any more. Ask for a new one.",
};
/**
 * KR-14: also what somebody reads whose copy of the app is from before codes
 * of eight digits and sent the six its field takes.
 */
const wrongLength = (length: number) => ({
  error: "wrong_code_length" as const,
  message: `The code has ${length} digits. If they don't all fit, this page is out of date: choose Reload if it is offered, or close all its windows and open it again. Then ask for a new code.`,
});
const RETRY_STEP_MS = 5 * 60 * 1000;
/** "25 minutes", "3 hours": rounded up, so that it is never too early. */
function waitInWords(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  return minutes <= 90 ? `${minutes} minutes` : `${Math.ceil(minutes / 60)} hours`;
}
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DELEGATED_TTL_MS = DELEGATED_SESSION_DAYS * 24 * 60 * 60 * 1000;
/** "Last used" is written at most this often. */
const TOUCH_AFTER_MS = 5 * 60 * 1000;

export interface DelegatedError {
  error: "unauthenticated" | "forbidden" | "not_found" | "internal_error";
  message: string;
}

function emailHint(email: string): string {
  const at = email.indexOf("@");
  if (at < 1) return "***@***";
  return `${email[0]}***@${email.slice(at + 1)}`;
}

export function createAuthService(deps: AuthServiceDeps) {
  const { repo, now, ctx, permit, ssoRequired, codeLength = 6 } = deps;
  const notPermitted = { error: "email_not_permitted" as const, message: "This account can't sign in this way" };

  function eventBase() {
    return {
      id: generateSecurityEventId(),
      requestId: ctx?.requestId ?? null,
      ip: ctx?.ip ?? null,
      userAgent: ctx?.userAgent ?? null,
      occurredAt: now(),
    };
  }

  /** KR-14: no code this time. Those already sent go on working. */
  async function refuseCode({ scope, retryAt }: { scope: "address" | "network"; retryAt: Date }, userId: string | null): Promise<StartLoginError> {
    await repo.recordSecurityEvent({
      ...eventBase(),
      eventType: "login.challenge.refused",
      outcome: scope === "address" ? "too_many_codes_for_address" : "too_many_codes_from_network",
      ...(userId ? { userId } : {}),
      metadata: { method: "email_code" },
    });
    // In steps of five minutes: when exactly a code was asked for is the person's own business.
    const retryAfterSeconds = Math.max(1, Math.ceil((retryAt.getTime() - now().getTime()) / RETRY_STEP_MS)) * (RETRY_STEP_MS / 1000);
    const sent = scope === "address" ? "Codes were sent to this email recently." : "Many codes were asked for from your network recently.";
    return { error: "too_many_codes", message: `${sent} You can ask for another in ${waitInWords(retryAfterSeconds)}.`, retryAfterSeconds };
  }

  async function resolveOrCreateUser(email: string, emailLower: string): Promise<IdentityResult<User>> {
    const existing = await repo.getUserByEmail(emailLower);
    if (existing.ok) return existing;

    const userId = generateUserId();
    const createResult = await repo.createUser({
      id: userId,
      email,
      emailLower,
      createdAt: now(),
    });

    if (!createResult.ok && createResult.error.kind === "conflict") {
      return repo.getUserByEmail(emailLower);
    }

    if (createResult.ok) {
      await repo.createAuthIdentity({
        id: generateAuthIdentityId(),
        userId,
        provider: "email",
        subject: emailLower,
        createdAt: now(),
      });
    }

    return createResult;
  }

  async function getSession(token: string): Promise<GetSessionResult | GetSessionError> {
    const parsed = parseSessionToken(token);
    if (!parsed) {
      return { error: "unauthenticated", message: "Invalid token format" };
    }

    const tokenHash = await hashSha256(parsed.secret);
    // PERF12d: one JOIN (session + user) instead of two serial queries.
    const sessionResult = await repo.getSessionWithUserByTokenHash(tokenHash);

    if (!sessionResult.ok) {
      return { error: "unauthenticated", message: "Session not found" };
    }

    const { session, user } = sessionResult.value;
    if (session.revokedAt !== null) {
      return { error: "unauthenticated", message: "Session has been revoked" };
    }
    if (session.expiresAt.getTime() <= now().getTime()) {
      return { error: "unauthenticated", message: "Session has expired" };
    }

    return {
      session: { id: sessionPublicId(session.id), expiresAt: session.expiresAt, createdAt: session.createdAt, label: session.label },
      user: {
        id: userPublicId(user.id),
        email: user.email,
        displayName: user.displayName,
        lastOrgSlug: user.lastOrgSlug,
      },
      lastSeenAt: session.lastSeenAt,
    };
  }

  /**
   * The person signed in with `token`, by a sign-in of their own: a delegated
   * session can neither make another nor see or end them (KU-8).
   */
  async function signedIn(token: string): Promise<{ userId: string; sessionId: string; email: string; expiresAt: Date } | DelegatedError> {
    const result = await getSession(token);
    if ("error" in result) return result;
    if (result.session.label !== null) return { error: "forbidden", message: "A connected app cannot do this" };
    const userId = parseUserPublicId(result.user.id);
    const parsed = parseSessionToken(token);
    if (!userId || !parsed) return { error: "internal_error", message: "Invalid user ID format" };
    return { userId, sessionId: parsed.sessionId, email: result.user.email, expiresAt: result.session.expiresAt };
  }

  return {
    signedIn,

    /** KU-8: a session of the same person's for an app of theirs. */
    async delegate(token: string, label: string): Promise<{ token: string; session: Session } | DelegatedError> {
      const person = await signedIn(token);
      if ("error" in person) return person;
      const id = generateSessionId();
      const secret = generateTokenSecret();
      const createdAt = now();
      const full = new Date(createdAt.getTime() + DELEGATED_TTL_MS);
      const expiresAt = (await ssoRequired?.(person.email)) && person.expiresAt < full ? person.expiresAt : full;
      const created = await repo.createSession({
        id,
        userId: person.userId,
        tokenHash: await hashSha256(secret),
        expiresAt,
        createdAt,
        label,
      });
      if (!created.ok) return { error: "internal_error", message: "Failed to create session" };
      const event = await repo.recordSecurityEvent({
        ...eventBase(),
        eventType: "session.delegated",
        outcome: "success",
        userId: person.userId,
        sessionId: id,
        metadata: { label },
      });
      if (!event.ok) {
        await repo.revokeSession(id, now());
        return { error: "internal_error", message: "Failed to record security event" };
      }
      return { token: buildSessionToken(id, secret), session: created.value };
    },

    async listDelegated(token: string): Promise<{ sessions: Session[] } | DelegatedError> {
      const person = await signedIn(token);
      if ("error" in person) return person;
      const listed = await repo.listDelegatedSessions(person.userId, now());
      if (!listed.ok) return { error: "internal_error", message: "Failed to list sessions" };
      return { sessions: listed.value };
    },

    async revokeDelegated(token: string, publicId: string): Promise<{ success: true } | DelegatedError> {
      const person = await signedIn(token);
      if ("error" in person) return person;
      const id = parseSessionPublicId(publicId);
      const revoked = id ? await repo.revokeDelegatedSession(person.userId, id, now()) : null;
      if (!revoked || (!revoked.ok && revoked.error.kind === "not_found")) return { error: "not_found", message: "No such connected app" };
      if (!revoked.ok) return { error: "internal_error", message: "Failed to revoke session" };
      await repo.recordSecurityEvent({
        ...eventBase(),
        eventType: "session.revoked",
        outcome: "success",
        userId: person.userId,
        sessionId: revoked.value.id,
        metadata: { label: revoked.value.label },
      });
      return { success: true };
    },

    async startLogin(email: string): Promise<StartLoginResult | StartLoginError> {
      const emailLower = email.trim().toLowerCase();
      // KR-14: before an account is looked for or made. The address's own limit
      // needs the account, and is kept where the code is saved.
      if (ctx?.clientNetwork) {
        const refused = await repo.codesRefused({ userId: null, clientNetwork: ctx.clientNetwork }, now());
        if (!refused.ok) return { error: "internal_error", message: "Failed to read the codes sent" };
        if (refused.value) return refuseCode(refused.value, null);
      }
      const userResult = await resolveOrCreateUser(email.trim(), emailLower);
      if (!userResult.ok) {
        return { error: "internal_error", message: "Failed to resolve user" };
      }

      // KR-13: no code is sent that could not be used. Asked for every address
      // alike: one without an account has just been given one, above.
      const paused = await repo.loginPaused(userResult.value.id, now());
      if (!paused.ok) return { error: "internal_error", message: "Failed to read login tries" };
      if (paused.value) {
        await repo.recordSecurityEvent({
          ...eventBase(),
          eventType: "login.challenge.refused",
          outcome: "address_paused",
          userId: userResult.value.id,
          metadata: { method: "email_code" },
        });
        return { error: "sign_in_paused", message: "Too many wrong codes were entered for this email. Try again later, or sign in another way." };
      }

      const code = generateCode(codeLength);
      const codeHash = await hashSha256(code);
      const challengeUuid = generateChallengeId();
      const currentTime = now();
      const expiresAt = new Date(currentTime.getTime() + CHALLENGE_TTL_MS);

      const challengeResult = await repo.createLoginChallenge({
        id: challengeUuid,
        userId: userResult.value.id,
        method: "email_code",
        codeHash,
        codeLength,
        clientNetwork: ctx?.clientNetwork ?? null,
        expiresAt,
        createdAt: currentTime,
      });

      if (!challengeResult.ok && challengeResult.error.kind === "too_many_codes") {
        return refuseCode(challengeResult.error, userResult.value.id);
      }
      if (!challengeResult.ok) {
        return { error: "internal_error", message: "Failed to create login challenge" };
      }

      const eventResult = await repo.recordSecurityEvent({
        ...eventBase(),
        eventType: "login.challenge.created",
        outcome: "success",
        userId: userResult.value.id,
        challengeId: challengeUuid,
        metadata: { method: "email_code" },
      });

      if (!eventResult.ok) {
        return { error: "internal_error", message: "Failed to record security event" };
      }

      return {
        challengeId: challengePublicId(challengeUuid),
        expiresAt,
        emailHint: emailHint(emailLower),
        rawCode: code,
        codeLength,
      };
    },

    async completeLogin(challengeId: string, code: string): Promise<CompleteLoginResult | CompleteLoginError> {
      const challengeUuid = parseChallengePublicId(challengeId);
      if (!challengeUuid) {
        await repo.recordSecurityEvent({
          ...eventBase(),
          eventType: "login.complete.failed",
          outcome: "invalid_challenge_format",
          metadata: { method: "email_code" },
        });
        return WRONG_CODE;
      }

      const codeHash = await hashSha256(code);
      const consumeResult = await repo.consumeLoginChallenge(challengeUuid, codeHash, now(), code.length);

      if (!consumeResult.ok) {
        const outcomeMap: Record<string, string> = {
          not_found: "invalid_code_or_challenge",
          wrong_code: "invalid_code_or_challenge",
          too_many_tries: "too_many_tries",
          address_paused: "address_paused",
          wrong_length: "wrong_length",
          expired: "expired_challenge",
          already_consumed: "already_consumed",
        };
        await repo.recordSecurityEvent({
          ...eventBase(),
          eventType: "login.complete.failed",
          outcome: outcomeMap[consumeResult.error.kind] ?? "internal_error",
          challengeId: challengeUuid,
          metadata: { method: "email_code" },
        });

        switch (consumeResult.error.kind) {
          case "not_found":
            return WRONG_CODE;
          case "wrong_code":
            return consumeResult.error.lastTry ? CODE_IS_DEAD : WRONG_CODE;
          case "expired":
          case "already_consumed":
          case "too_many_tries":
          case "address_paused":
            return CODE_IS_DEAD;
          case "wrong_length":
            return wrongLength(consumeResult.error.length);
          default:
            return { error: "internal_error", message: "Failed to complete login" };
        }
      }

      const challenge = consumeResult.value;
      const userResult = await repo.getUserById(challenge.userId);
      if (!userResult.ok) {
        return { error: "internal_error", message: "Failed to resolve user" };
      }
      if (permit && !(await permit(userResult.value.email))) return notPermitted;

      const sessionUuid = generateSessionId();
      const secret = generateTokenSecret();
      const tokenHash = await hashSha256(secret);
      const currentTime = now();
      const expiresAt = new Date(currentTime.getTime() + SESSION_TTL_MS);

      const sessionResult = await repo.createSession({
        id: sessionUuid,
        userId: challenge.userId,
        tokenHash,
        expiresAt,
        createdAt: currentTime,
      });

      if (!sessionResult.ok) {
        return { error: "internal_error", message: "Failed to create session" };
      }

      const eventResult = await repo.recordSecurityEvent({
        ...eventBase(),
        eventType: "session.created",
        outcome: "success",
        userId: challenge.userId,
        sessionId: sessionUuid,
        challengeId: challengeUuid,
        metadata: { method: "email_code" },
      });

      if (!eventResult.ok) {
        return { error: "internal_error", message: "Failed to record security event" };
      }

      const user = userResult.value;
      return {
        token: buildSessionToken(sessionUuid, secret),
        expiresAt,
        user: { id: userPublicId(user.id), email: user.email, displayName: user.displayName },
      };
    },

    async loginWithOAuth(
      input: LoginWithOAuthInput,
    ): Promise<LoginWithOAuthResult | LoginWithOAuthError> {
      const { provider, subject } = input;
      const method = provider.startsWith("sso:") ? "sso" : "oauth";

      let userId: string;

      // 1. Returning identity: a prior login already linked this provider subject.
      const existing = await repo.getAuthIdentityByProviderSubject(provider, subject);
      if (existing.ok) {
        userId = existing.value.userId;
      } else {
        // First time we've seen this provider subject. We require a VERIFIED
        // email to safely link to (or create) an account. An unverified
        // provider email must never attach to, hijack, or seed an account —
        // and because `email_lower` is unique, we cannot create a parallel
        // account for an email an existing user already owns. So: verified or
        // bust.
        const email = (input.email ?? "").trim();
        const emailLower = email.toLowerCase();
        if (!email) {
          return { error: "email_required", message: "No email available from provider" };
        }
        if (!input.emailVerified) {
          return { error: "email_unverified", message: "Provider email is not verified" };
        }
        if (permit && !(await permit(email))) return notPermitted;

        // Account-linking policy: link by verified email when an account
        // already exists; otherwise create a fresh one.
        let resolvedUser: User | null = null;
        let createdUser = false;
        const byEmail = await repo.getUserByEmail(emailLower);
        if (byEmail.ok) {
          resolvedUser = byEmail.value;
        } else {
          const newUserId = generateUserId();
          const created = await repo.createUser({
            id: newUserId,
            email,
            emailLower,
            displayName: input.displayName ?? null,
            createdAt: now(),
          });
          if (created.ok) {
            resolvedUser = created.value;
            createdUser = true;
          } else if (created.error.kind === "conflict") {
            // Lost a create race on the email — resolve to the winner.
            const refetch = await repo.getUserByEmail(emailLower);
            if (!refetch.ok) return { error: "internal_error", message: "Failed to resolve user" };
            resolvedUser = refetch.value;
          } else {
            return { error: "internal_error", message: "Failed to create user" };
          }
        }

        userId = resolvedUser.id;

        const link = await repo.createAuthIdentity({
          id: generateAuthIdentityId(),
          userId,
          provider,
          subject,
          metadata: { emailVerified: input.emailVerified },
          createdAt: now(),
        });
        if (!link.ok && link.error.kind === "conflict") {
          // A concurrent callback linked the same subject — defer to the winner.
          const resolved = await repo.getAuthIdentityByProviderSubject(provider, subject);
          if (resolved.ok) userId = resolved.value.userId;
        }

        await repo.recordSecurityEvent({
          ...eventBase(),
          eventType: createdUser ? "user.created" : "auth_identity.linked",
          outcome: "success",
          userId,
          metadata: { provider, method, linkedExistingUser: !createdUser },
        });
      }

      // 2. Resolve the user record for the response payload.
      const userResult = await repo.getUserById(userId);
      if (!userResult.ok) {
        return { error: "internal_error", message: "Failed to resolve user" };
      }
      // Asked of the account too: one linked before may have another email.
      if (permit && !(await permit(userResult.value.email))) return notPermitted;

      // 3. Issue a session (same opaque-token model as email login).
      const sessionUuid = generateSessionId();
      const secret = generateTokenSecret();
      const tokenHash = await hashSha256(secret);
      const currentTime = now();
      const expiresAt = new Date(currentTime.getTime() + SESSION_TTL_MS);

      const sessionResult = await repo.createSession({
        id: sessionUuid,
        userId,
        tokenHash,
        expiresAt,
        createdAt: currentTime,
      });
      if (!sessionResult.ok) {
        return { error: "internal_error", message: "Failed to create session" };
      }

      const eventResult = await repo.recordSecurityEvent({
        ...eventBase(),
        eventType: "session.created",
        outcome: "success",
        userId,
        sessionId: sessionUuid,
        metadata: { method, provider },
      });
      if (!eventResult.ok) {
        return { error: "internal_error", message: "Failed to record security event" };
      }

      const user = userResult.value;
      return {
        token: buildSessionToken(sessionUuid, secret),
        expiresAt,
        user: { id: userPublicId(user.id), email: user.email, displayName: user.displayName },
      };
    },

    async getSession(token: string): Promise<GetSessionResult | GetSessionError> {
      return getSession(token);
    },

    async getProfile(token: string): Promise<GetSessionResult | GetSessionError> {
      // Profile read reuses session resolution — same shape.
      return getSession(token);
    },

    async updateProfile(
      token: string,
      input: { displayName?: string | null; lastOrgSlug?: string | null },
    ): Promise<UpdateProfileResult | UpdateProfileError> {
      // Validate session
      const sessionResult = await getSession(token);
      if ("error" in sessionResult) {
        return { error: "unauthenticated", message: sessionResult.message };
      }

      if (sessionResult.session.label !== null) {
        return { error: "forbidden", message: "A connected app cannot do this" };
      }

      // Reject API-key/service-principal tokens (they don't parse as session tokens)
      const parsed = parseSessionToken(token);
      if (!parsed) {
        return { error: "forbidden", message: "API keys cannot update user profiles" };
      }

      // Resolve internal user ID from public ID
      const publicId = sessionResult.user.id;
      const uuid = parseUserPublicId(publicId);
      if (!uuid) {
        return { error: "internal_error", message: "Invalid user ID format" };
      }

      // Partial update: forward only the fields the caller provided.
      const patch: { displayName?: string | null; lastOrgSlug?: string | null; updatedAt: Date } = {
        updatedAt: now(),
      };
      const changedFields: string[] = [];
      if (input.displayName !== undefined) {
        patch.displayName = input.displayName;
        changedFields.push("displayName");
      }
      if (input.lastOrgSlug !== undefined) {
        patch.lastOrgSlug = input.lastOrgSlug;
        changedFields.push("lastOrgSlug");
      }

      const updateResult = await repo.updateUserProfile(uuid, patch);

      if (!updateResult.ok) {
        return { error: "internal_error", message: "Failed to update profile" };
      }

      // Record a security event only for meaningful identity changes. The
      // last-org hint updates on routine navigation, so it must not spam the
      // audit log.
      if (changedFields.includes("displayName")) {
        await repo.recordSecurityEvent({
          ...eventBase(),
          eventType: "user.profile.updated",
          outcome: "success",
          userId: uuid,
          metadata: { changedFields },
        });
      }

      const user = updateResult.value;
      return {
        user: {
          id: userPublicId(user.id),
          email: user.email,
          displayName: user.displayName,
          lastOrgSlug: user.lastOrgSlug,
        },
      };
    },

    async resolveBearer(token: string): Promise<ResolveBearerResult | ResolveBearerError> {
      // Try session token first (sps_ses_ prefix)
      const parsed = parseSessionToken(token);
      if (parsed) {
        const sessionResult = await getSession(token);
        if ("error" in sessionResult) {
          return { error: "unauthenticated", message: sessionResult.message };
        }
        // KU-8: "Last used" in Connected apps. A failed write refuses nobody.
        if (sessionResult.session.label !== null && now().getTime() - sessionResult.lastSeenAt.getTime() > TOUCH_AFTER_MS) {
          await repo.touchSession(parsed.sessionId, now());
        }
        return {
          actorType: "user",
          actorId: sessionResult.user.id,
          email: sessionResult.user.email,
          displayName: sessionResult.user.displayName,
          session: sessionResult.session,
          user: sessionResult.user,
        };
      }

      // Try API key resolution
      const keyHash = await hashSha256(token);
      const apiKeyResult = await repo.getApiKeyByKeyHash(keyHash);
      if (!apiKeyResult.ok) {
        return { error: "unauthenticated", message: "Invalid bearer token" };
      }

      const apiKey = apiKeyResult.value;
      if (apiKey.status !== "active") {
        return { error: "unauthenticated", message: "API key is not active" };
      }
      if (apiKey.revokedAt !== null) {
        return { error: "unauthenticated", message: "API key has been revoked" };
      }
      if (apiKey.expiresAt !== null && apiKey.expiresAt.getTime() <= now().getTime()) {
        return { error: "unauthenticated", message: "API key has expired" };
      }

      // KU-2: "Used today" in Settings. A failed write does not refuse the caller.
      await repo.touchApiKeyLastUsed(apiKey.id, now());

      // Resolve service principal for display name
      const spResult = await repo.getServicePrincipalById(apiKey.servicePrincipalId);
      const displayName = spResult.ok ? spResult.value.displayName : null;
      const projectId = spResult.ok ? spResult.value.projectId : null;

      return {
        actorType: "service_principal",
        actorId: `sp_${apiKey.servicePrincipalId.replace(/-/g, "")}`,
        orgId: apiKey.orgId,
        projectId,
        displayName,
      };
    },

    async logout(token: string): Promise<{ success: true } | LogoutError> {
      const parsed = parseSessionToken(token);
      if (!parsed) {
        return { error: "unauthenticated", message: "Invalid token format" };
      }

      const tokenHash = await hashSha256(parsed.secret);
      const sessionResult = await repo.getSessionByTokenHash(tokenHash);

      if (!sessionResult.ok) {
        return { error: "unauthenticated", message: "Session not found" };
      }

      const session = sessionResult.value;
      if (session.revokedAt === null) {
        await repo.revokeSession(session.id, now());

        const eventResult = await repo.recordSecurityEvent({
          ...eventBase(),
          eventType: "session.revoked",
          outcome: "success",
          userId: session.userId,
          sessionId: session.id,
          metadata: {},
        });

        if (!eventResult.ok) {
          return { error: "internal_error", message: "Failed to record security event" };
        }
      }

      return { success: true };
    },
  };
}
