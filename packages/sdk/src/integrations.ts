import type { CompleteMailRequest, CompleteMailResponse, ConnectMailRequest, ConnectMailResponse, DisconnectMailResponse, ListMailAccountsResponse, MailProviderId } from "@saas/contracts/mail";
import type {
  CompleteGithubConnectRequest,
  CompleteGithubConnectResponse,
  ConnectIntegrationRequest,
  PreviewGithubConnectRequest,
  PreviewGithubConnectResponse,
  IssueIntegrationTokenRequest,
  IssueIntegrationTokenResponse,
  CreateRepoLinkRequest,
  CreateRepoLinkResponse,
  DeleteRepoLinkResponse,
  ListRepoLinksResponse,
  ListRepositoriesResponse,
  UpdateRepoLinkRequest,
  UpdateRepoLinkResponse,
  ConnectIntegrationResponse,
  GetIntegrationResponse,
  ListIntegrationsResponse,
  ListInboundDeliveriesResponse,
  ReplayInboundDeliveryResponse,
  RevokeIntegrationResponse,
} from "@saas/contracts/integrations";

import type {
  CalendarProviderId,
  CompleteCalendarRequest,
  CompleteCalendarResponse,
  ConnectCalendarRequest,
  ConnectCalendarResponse,
  DisconnectCalendarResponse,
  ListCalendarAccountsResponse,
  ListCalendarEventsResponse,
} from "@saas/contracts/calendar";

import type { Transport, RequestOptions } from "./transport.js";

/**
 * Integrations resource client (GitHub App connections).
 *
 * Org-scoped: every method takes `orgId` as the first argument.
 * Maps to `apps/integrations-worker` via the api-edge `integrations-facade`.
 */
export class IntegrationsClient {
  /** The caller's own read-only calendar (KG-15): `client.integrations.calendar`. */
  readonly calendar: CalendarClient;
  /** KX-3: the member's own mail, to send a follow-up with. */
  readonly mail: MailClient;

  constructor(private readonly transport: Transport) {
    this.calendar = new CalendarClient(transport);
    this.mail = new MailClient(transport);
  }

  /** GET /v1/organizations/:orgId/integrations */
  list(orgId: string, opts: RequestOptions = {}): Promise<ListIntegrationsResponse> {
    return this.transport.request<ListIntegrationsResponse>(
      {
        method: "GET",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/integrations`,
      },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/integrations/:connectionId */
  get(orgId: string, connectionId: string, opts: RequestOptions = {}): Promise<GetIntegrationResponse> {
    return this.transport.request<GetIntegrationResponse>(
      {
        method: "GET",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/integrations/${encodeURIComponent(connectionId)}`,
      },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/integrations/github/connect
   *
   * Returns a pending connection plus the provider install URL carrying the
   * signed single-use state. Open the URL in a popup; GitHub's redirect comes
   * back to `{appOrigin}/integrations/github/connected`, where
   * {@link IntegrationsClient.completeGithub} finishes it as the same member.
   */
  connectGithub(
    orgId: string,
    body: ConnectIntegrationRequest,
    opts: RequestOptions = {},
  ): Promise<ConnectIntegrationResponse> {
    return this.transport.request<ConnectIntegrationResponse>(
      {
        method: "POST",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/integrations/github/connect`,
        body,
      },
      opts,
    );
  }

  /** POST /v1/organizations/:orgId/integrations/github/preview — the account to confirm before completing (KU-9). */
  previewGithub(
    orgId: string,
    body: PreviewGithubConnectRequest,
    opts: RequestOptions = {},
  ): Promise<PreviewGithubConnectResponse> {
    return this.transport.request<PreviewGithubConnectResponse>(
      {
        method: "POST",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/integrations/github/preview`,
        body,
      },
      opts,
    );
  }

  /** POST /v1/organizations/:orgId/integrations/github/complete — as the member who started it (KU-9). */
  completeGithub(
    orgId: string,
    body: CompleteGithubConnectRequest,
    opts: RequestOptions = {},
  ): Promise<CompleteGithubConnectResponse> {
    return this.transport.request<CompleteGithubConnectResponse>(
      {
        method: "POST",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/integrations/github/complete`,
        body,
      },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/integrations/:connectionId/deliveries */
  listDeliveries(
    orgId: string,
    connectionId: string,
    opts: RequestOptions = {},
  ): Promise<ListInboundDeliveriesResponse> {
    return this.transport.request<ListInboundDeliveriesResponse>(
      {
        method: "GET",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/integrations/${encodeURIComponent(connectionId)}/deliveries`,
      },
      opts,
    );
  }

  /**
   * POST .../integrations/:connectionId/deliveries/:deliveryId/replay
   *
   * Re-runs normalize/emit from the persisted inbox row — never re-trusts
   * the wire.
   */
  replayDelivery(
    orgId: string,
    connectionId: string,
    deliveryId: string,
    opts: RequestOptions = {},
  ): Promise<ReplayInboundDeliveryResponse> {
    return this.transport.request<ReplayInboundDeliveryResponse>(
      {
        method: "POST",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/integrations/${encodeURIComponent(connectionId)}/deliveries/${encodeURIComponent(deliveryId)}/replay`,
        body: {},
      },
      opts,
    );
  }

  /** GET .../integrations/:connectionId/repositories?query= */
  listRepositories(
    orgId: string,
    connectionId: string,
    query?: string,
    opts: RequestOptions = {},
  ): Promise<ListRepositoriesResponse> {
    const qs = query ? `?query=${encodeURIComponent(query)}` : "";
    return this.transport.request<ListRepositoriesResponse>(
      {
        method: "GET",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/integrations/${encodeURIComponent(connectionId)}/repositories${qs}`,
      },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/projects/:projectId/repo-links */
  listRepoLinks(
    orgId: string,
    projectId: string,
    opts: RequestOptions = {},
  ): Promise<ListRepoLinksResponse> {
    return this.transport.request<ListRepoLinksResponse>(
      {
        method: "GET",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}/repo-links`,
      },
      opts,
    );
  }

  /** POST /v1/organizations/:orgId/projects/:projectId/repo-links */
  createRepoLink(
    orgId: string,
    projectId: string,
    body: CreateRepoLinkRequest,
    opts: RequestOptions = {},
  ): Promise<CreateRepoLinkResponse> {
    return this.transport.request<CreateRepoLinkResponse>(
      {
        method: "POST",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}/repo-links`,
        body,
      },
      opts,
    );
  }

  /** PATCH .../repo-links/:repoLinkId */
  updateRepoLink(
    orgId: string,
    projectId: string,
    repoLinkId: string,
    body: UpdateRepoLinkRequest,
    opts: RequestOptions = {},
  ): Promise<UpdateRepoLinkResponse> {
    return this.transport.request<UpdateRepoLinkResponse>(
      {
        method: "PATCH",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}/repo-links/${encodeURIComponent(repoLinkId)}`,
        body,
      },
      opts,
    );
  }

  /** DELETE .../repo-links/:repoLinkId (soft unlink) */
  unlinkRepoLink(
    orgId: string,
    projectId: string,
    repoLinkId: string,
    opts: RequestOptions = {},
  ): Promise<DeleteRepoLinkResponse> {
    return this.transport.request<DeleteRepoLinkResponse>(
      {
        method: "DELETE",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/projects/${encodeURIComponent(projectId)}/repo-links/${encodeURIComponent(repoLinkId)}`,
      },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/integrations/github/token — the broker.
   *
   * Exchanges the caller's control-plane credential for a short-lived
   * (≤1h), repo-scoped GitHub installation token. Repositories must be
   * linked to projects in the organization; permissions must be within the
   * App's grant. The token is returned exactly once — handle it like a
   * password and let it expire (it is never cached platform-side).
   */
  issueGithubToken(
    orgId: string,
    body: IssueIntegrationTokenRequest,
    opts: RequestOptions = {},
  ): Promise<IssueIntegrationTokenResponse> {
    return this.transport.request<IssueIntegrationTokenResponse>(
      {
        method: "POST",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/integrations/github/token`,
        body,
      },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/integrations/:connectionId */
  revoke(
    orgId: string,
    connectionId: string,
    opts: RequestOptions = {},
  ): Promise<RevokeIntegrationResponse> {
    return this.transport.request<RevokeIntegrationResponse>(
      {
        method: "DELETE",
        path: `/v1/organizations/${encodeURIComponent(orgId)}/integrations/${encodeURIComponent(connectionId)}`,
      },
      opts,
    );
  }
}

/**
 * The caller's own read-only calendar connections (keeper-meetings KG-15).
 * Each member connects their own; nothing here reads anyone else's.
 */
export class CalendarClient {
  constructor(private readonly transport: Transport) {}

  private base(orgId: string): string {
    return `/v1/organizations/${encodeURIComponent(orgId)}/integrations/calendar`;
  }

  /** GET /v1/organizations/:orgId/integrations/calendar */
  accounts(orgId: string, opts: RequestOptions = {}): Promise<ListCalendarAccountsResponse> {
    return this.transport.request<ListCalendarAccountsResponse>({ method: "GET", path: this.base(orgId) }, opts);
  }

  /**
   * POST /v1/organizations/:orgId/integrations/calendar/:provider/connect
   *
   * Answers the provider's consent URL; open it in a popup. The provider
   * returns the browser to the app's `CALENDAR_CONNECTED_PATH`, where
   * {@link CalendarClient.complete} finishes with the PKCE verifier.
   */
  connect(
    orgId: string,
    provider: CalendarProviderId,
    body: ConnectCalendarRequest,
    opts: RequestOptions = {},
  ): Promise<ConnectCalendarResponse> {
    return this.transport.request<ConnectCalendarResponse>(
      { method: "POST", path: `${this.base(orgId)}/${encodeURIComponent(provider)}/connect`, body },
      opts,
    );
  }

  /** POST /v1/organizations/:orgId/integrations/calendar/:provider/complete — as the member who started it. */
  complete(
    orgId: string,
    provider: CalendarProviderId,
    body: CompleteCalendarRequest,
    opts: RequestOptions = {},
  ): Promise<CompleteCalendarResponse> {
    return this.transport.request<CompleteCalendarResponse>(
      { method: "POST", path: `${this.base(orgId)}/${encodeURIComponent(provider)}/complete`, body },
      opts,
    );
  }

  /** DELETE /v1/organizations/:orgId/integrations/calendar/:provider — deletes the stored token. */
  disconnect(orgId: string, provider: CalendarProviderId, opts: RequestOptions = {}): Promise<DisconnectCalendarResponse> {
    return this.transport.request<DisconnectCalendarResponse>(
      { method: "DELETE", path: `${this.base(orgId)}/${encodeURIComponent(provider)}` },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/integrations/calendar/events?from=&to= (at most eight days). */
  events(orgId: string, window: { from: Date | string; to: Date | string }, opts: RequestOptions = {}): Promise<ListCalendarEventsResponse> {
    const iso = (d: Date | string): string => (typeof d === "string" ? d : d.toISOString());
    return this.transport.request<ListCalendarEventsResponse>(
      { method: "GET", path: `${this.base(orgId)}/events`, query: { from: iso(window.from), to: iso(window.to) } },
      opts,
    );
  }
}

/** The member's own Gmail or Outlook, to send with (keeper-followup KX-3). It connects as {@link CalendarClient} does. */
export class MailClient {
  constructor(private readonly transport: Transport) {}

  private path(orgId: string, rest = ""): string {
    return `/v1/organizations/${encodeURIComponent(orgId)}/integrations/mail${rest}`;
  }

  accounts(orgId: string, opts: RequestOptions = {}): Promise<ListMailAccountsResponse> {
    return this.transport.request<ListMailAccountsResponse>({ method: "GET", path: this.path(orgId) }, opts);
  }

  connect(orgId: string, provider: MailProviderId, body: ConnectMailRequest, opts: RequestOptions = {}): Promise<ConnectMailResponse> {
    return this.transport.request<ConnectMailResponse>({ method: "POST", path: this.path(orgId, `/${provider}/connect`), body }, opts);
  }

  complete(orgId: string, provider: MailProviderId, body: CompleteMailRequest, opts: RequestOptions = {}): Promise<CompleteMailResponse> {
    return this.transport.request<CompleteMailResponse>({ method: "POST", path: this.path(orgId, `/${provider}/complete`), body }, opts);
  }

  disconnect(orgId: string, provider: MailProviderId, opts: RequestOptions = {}): Promise<DisconnectMailResponse> {
    return this.transport.request<DisconnectMailResponse>({ method: "DELETE", path: this.path(orgId, `/${provider}`) }, opts);
  }
}
