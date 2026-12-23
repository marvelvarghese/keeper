import type {
  DelegateSessionResponse,
  DelegatedSessionsResponse,
  LoginCompleteRequest,
  LoginCompleteResponse,
  LoginStartRequest,
  LoginStartResponse,
  LogoutResponse,
  OAuthProvidersResponse,
  SignInIntent,
  ProfileResponse,
  SessionResponse,
  UpdateProfileRequest,
} from "@saas/contracts/auth";
import type { JoinableWorkspace, JoinableWorkspacesResponse, SsoStartRequest, SsoStartResponse } from "@saas/contracts/sso";

import type { RequestOptions, Transport } from "./transport.js";

/**
 * Auth resource client (Task 0103).
 *
 * Wraps the identity-worker public auth surface exposed by the api-edge
 * `auth-facade` route table:
 *   - POST   /v1/auth/login/start
 *   - POST   /v1/auth/login/complete
 *   - GET    /v1/auth/session
 *   - POST   /v1/auth/logout
 *   - GET    /v1/auth/profile
 *   - PATCH  /v1/auth/profile
 *   - POST   /v1/auth/sessions/delegate
 *   - GET    /v1/auth/sessions
 *   - DELETE /v1/auth/sessions/{id}
 *
 * Stripe parity: `loginStart`, `loginComplete`, and `logout` are POSTs that
 * accept a caller-owned `idempotencyKey` via `RequestOptions`. The SDK MUST
 * NOT auto-generate one — it is forwarded verbatim if present, omitted
 * otherwise. The API ignores it here: no answer under `/v1/auth` is stored for
 * a replay, so a repeated call runs again.
 *
 * Note: `/v1/auth/resolve` is intentionally NOT exposed — that endpoint is
 * internal to service-binding bearer resolution. `/v1/auth/security-events`
 * is also out of scope here; it lives on `SecurityEventsClient` (Task 0099).
 */
export class AuthClient {
  constructor(private readonly transport: Transport) {}

  /** POST /v1/auth/login/start */
  loginStart(
    input: LoginStartRequest,
    opts: RequestOptions = {},
  ): Promise<LoginStartResponse> {
    return this.transport.request<LoginStartResponse>(
      {
        method: "POST",
        path: "/v1/auth/login/start",
        body: input,
      },
      opts,
    );
  }

  /** POST /v1/auth/login/complete */
  loginComplete(
    input: LoginCompleteRequest,
    opts: RequestOptions = {},
  ): Promise<LoginCompleteResponse> {
    return this.transport.request<LoginCompleteResponse>(
      {
        method: "POST",
        path: "/v1/auth/login/complete",
        body: input,
      },
      opts,
    );
  }

  /** GET /v1/auth/oauth/providers — the configured OAuth sign-in providers. */
  listOAuthProviders(opts: RequestOptions = {}): Promise<OAuthProvidersResponse> {
    return this.transport.request<OAuthProvidersResponse>(
      {
        method: "GET",
        path: "/v1/auth/oauth/providers",
      },
      opts,
    );
  }

  /**
   * Build the absolute URL that begins an OAuth login. This is NOT an XHR
   * endpoint — assign it to `window.location` so the provider redirect and the
   * state-cookie handshake run as top-level browser navigations.
   *
   * @param providerId provider id from {@link listOAuthProviders} (e.g. "github")
   * @param returnTo   absolute URL the user is returned to after sign-in
   *                   (must be an allow-listed console origin server-side)
   * @param intent     why the person is signing in, when the app knows:
   *                   `"invite"` for somebody following an invitation link,
   *                   so a first sign-in does not also make them a workspace
   */
  oauthStartUrl(providerId: string, returnTo: string, intent?: SignInIntent): string {
    const url = new URL(
      `${this.transport.baseUrl}/v1/auth/oauth/${encodeURIComponent(providerId)}/start`,
    );
    url.searchParams.set("return_to", returnTo);
    if (intent) url.searchParams.set("intent", intent);
    return url.toString();
  }

  /**
   * Whether this email signs in through its workspace's identity provider
   * (KT-6), and where to send the browser if so. Assign `redirectUrl` to
   * `window.location`: what follows is navigations, as with {@link oauthStartUrl}.
   */
  ssoStart(input: SsoStartRequest, opts: RequestOptions = {}): Promise<SsoStartResponse> {
    return this.transport.request<SsoStartResponse>({ method: "POST", path: "/v1/auth/sso/start", body: input }, opts);
  }

  /** The workspaces the signed-in person's email domain lets them join (KT-6). */
  joinableWorkspaces(opts: RequestOptions = {}): Promise<JoinableWorkspacesResponse> {
    return this.transport.request<JoinableWorkspacesResponse>({ method: "GET", path: "/v1/auth/joinable-workspaces" }, opts);
  }

  joinWorkspace(orgId: string, opts: RequestOptions = {}): Promise<{ workspace: JoinableWorkspace }> {
    return this.transport.request<{ workspace: JoinableWorkspace }>({ method: "POST", path: "/v1/auth/joinable-workspaces", body: { orgId } }, opts);
  }

  /** GET /v1/auth/session */
  getSession(opts: RequestOptions = {}): Promise<SessionResponse> {
    return this.transport.request<SessionResponse>(
      {
        method: "GET",
        path: "/v1/auth/session",
      },
      opts,
    );
  }

  /** POST /v1/auth/logout */
  logout(opts: RequestOptions = {}): Promise<LogoutResponse> {
    return this.transport.request<LogoutResponse>(
      {
        method: "POST",
        path: "/v1/auth/logout",
      },
      opts,
    );
  }

  /**
   * POST /v1/auth/sessions/delegate — a session of the caller's for an app of
   * theirs. The token is in this answer only, and may do only what
   * `isDelegatedRoute` of the contracts says.
   */
  delegateSession(label: string, opts: RequestOptions = {}): Promise<DelegateSessionResponse> {
    return this.transport.request<DelegateSessionResponse>({ method: "POST", path: "/v1/auth/sessions/delegate", body: { label } }, opts);
  }

  /** GET /v1/auth/sessions — the caller's connected apps. */
  listDelegatedSessions(opts: RequestOptions = {}): Promise<DelegatedSessionsResponse> {
    return this.transport.request<DelegatedSessionsResponse>({ method: "GET", path: "/v1/auth/sessions" }, opts);
  }

  /** DELETE /v1/auth/sessions/{id} — disconnect one. */
  revokeDelegatedSession(id: string, opts: RequestOptions = {}): Promise<{ success: true }> {
    return this.transport.request<{ success: true }>({ method: "DELETE", path: `/v1/auth/sessions/${encodeURIComponent(id)}` }, opts);
  }

  /** GET /v1/auth/profile */
  getProfile(opts: RequestOptions = {}): Promise<ProfileResponse> {
    return this.transport.request<ProfileResponse>(
      {
        method: "GET",
        path: "/v1/auth/profile",
      },
      opts,
    );
  }

  /** PATCH /v1/auth/profile */
  updateProfile(
    input: UpdateProfileRequest,
    opts: RequestOptions = {},
  ): Promise<ProfileResponse> {
    return this.transport.request<ProfileResponse>(
      {
        method: "PATCH",
        path: "/v1/auth/profile",
        body: input,
      },
      opts,
    );
  }
}
