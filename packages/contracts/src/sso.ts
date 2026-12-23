// keeper-teams KT-6 (design §5): a workspace's email domains and the identity
// provider its people sign in through.

/** The roles a domain or a connection can give a person it lets in. */
export const SSO_ROLES = ["viewer", "builder"] as const;
export type SsoRole = (typeof SSO_ROLES)[number];
export const SSO_PROTOCOLS = ["oidc", "saml"] as const;
export type SsoProtocol = (typeof SSO_PROTOCOLS)[number];
export const SSO_STATUSES = ["draft", "active", "disabled"] as const;
export type SsoStatus = (typeof SSO_STATUSES)[number];

/** Where a workspace proves a domain: a TXT record at `_keeper.<domain>`. */
export const DOMAIN_RECORD_PREFIX = "_keeper";
export const DOMAIN_TOKEN_PREFIX = "keeper-verify=";

export const SSO_ERROR_CODES = {
  /** 403 from `login/start`: this email signs in through its workspace's identity provider. */
  REQUIRED: "sso_required",
  /** 422: gmail.com and the like belong to nobody. */
  PUBLIC_DOMAIN: "public_email_domain",
  /** 409: the TXT record is not there, or not yet. */
  NOT_FOUND_IN_DNS: "domain_record_not_found",
  /** 409: another workspace has verified it. */
  DOMAIN_TAKEN: "domain_taken",
  /** 409: needs an active connection that somebody has signed in through. */
  NEEDS_CONNECTION: "needs_working_connection",
  /** 409: one connection is active at a time. */
  ANOTHER_ACTIVE: "another_connection_active",
  /** 503: this instance has no key to keep client secrets with. */
  NOT_CONFIGURED: "sso_not_configured",
  /** 422: the identity provider did not answer as the settings say. */
  PROVIDER_UNREACHABLE: "identity_provider_unreachable",
} as const;

/** `error=` values the app's `/auth/callback` gets from a sign-in through an identity provider. */
export const SSO_CALLBACK_ERRORS = ["sso_unavailable", "sso_failed", "sso_expired", "sso_email_missing", "sso_email_unverified", "sso_email_domain", "sso_required"] as const;
export type SsoCallbackError = (typeof SSO_CALLBACK_ERRORS)[number];

export interface PublicOrgDomain {
  id: string;
  domain: string;
  /** The TXT record that proves it. */
  record: { name: string; value: string };
  verifiedAt: string | null;
  /** Since when the record of a verified domain has been gone. Some days later it stops being verified. */
  recordMissingSince: string | null;
  /** People with an email here may join without an invitation. */
  autoJoin: boolean;
  autoJoinRole: SsoRole;
  requireSso: boolean;
}
export interface ListOrgDomainsResponse {
  domains: PublicOrgDomain[];
}
export interface OrgDomainResponse {
  domain: PublicOrgDomain;
}
export interface AddOrgDomainRequest {
  domain: string;
}
export interface UpdateOrgDomainRequest {
  autoJoin?: boolean;
  autoJoinRole?: SsoRole;
  requireSso?: boolean;
}

export interface PublicSsoConnection {
  id: string;
  protocol: SsoProtocol;
  name: string;
  defaultRole: SsoRole;
  status: SsoStatus;
  lastSignInAt: string | null;
  oidc: { issuer: string; clientId: string; hasClientSecret: boolean; acceptUnverifiedEmail: boolean } | null;
  saml: { entityId: string; ssoUrl: string; certificates: string[] } | null;
  /** What to enter at the identity provider. */
  provider: { redirectUrl: string; entityId: string | null };
}
export interface ListSsoConnectionsResponse {
  connections: PublicSsoConnection[];
  /** False where this instance has no key for client secrets: only SAML can be set up. */
  oidcAvailable: boolean;
  /** Owners change connections; admins see them. */
  canChange: boolean;
}
export interface SsoConnectionResponse {
  connection: PublicSsoConnection;
}
export interface OidcSettings {
  issuer: string;
  clientId: string;
  /** Write-only; leave out to keep the one there. */
  clientSecret?: string;
  /**
   * Take an email from a provider that does not say it checked it, as Entra ID
   * does not. Safe only where people cannot set their own address there. One
   * the provider says it did not check is never taken.
   */
  acceptUnverifiedEmail?: boolean;
}
export interface SamlSettings {
  entityId: string;
  ssoUrl: string;
  /** PEM certificates; more than one while the provider changes its key. */
  certificates: string[];
}
export interface CreateSsoConnectionRequest {
  protocol: SsoProtocol;
  name: string;
  defaultRole?: SsoRole;
  oidc?: OidcSettings;
  saml?: SamlSettings;
}
export interface UpdateSsoConnectionRequest {
  name?: string;
  defaultRole?: SsoRole;
  status?: "active" | "disabled";
  oidc?: Partial<OidcSettings>;
  saml?: Partial<SamlSettings>;
}

export interface SsoStartRequest {
  email: string;
  /** The app's `/auth/callback`. */
  returnTo: string;
  intent?: "invite";
}
/** `notice=` beside the token: they are signed in, and the workspace had no place left. */
export const SSO_NOTICE_FULL = "workspace_full";
/** Where to send the browser, or that this email signs in as anyone does. */
export type SsoStartResponse = { sso: false } | { sso: true; name: string; redirectUrl: string };

export interface JoinableWorkspace {
  id: string;
  name: string;
  slug: string;
}
export interface JoinableWorkspacesResponse {
  workspaces: JoinableWorkspace[];
}

/** identity-worker → membership-worker, `POST /v1/internal/membership/members`. */
export interface InternalJoinRequest {
  /** A bare UUID. */
  orgId: string;
  /** `usr_…` */
  subjectId: string;
  /** Shown to be theirs. An invitation waiting for it gives them its role instead, and is used up. */
  email: string;
  role: SsoRole;
  /** `scim` (KT-7): the directory has them, so it brings back somebody who was removed. */
  via: "domain" | "sso" | "scim";
  /** The SCIM token that did it, with `scim`. */
  by?: string;
  /** They are on their way to accept their invitation: do nothing when there is one. */
  leaveInvitation?: boolean;
  /** Only say what would happen. */
  check?: boolean;
}
export interface InternalJoinResponse {
  /** `removed`: somebody took them out, and only an invitation or the directory brings them back. `full`: the plan's member limit. `invited`: left to accept their invitation. */
  outcome: "invited" | "joined" | "member" | "removed" | "full" | "can_join";
  organization: JoinableWorkspace;
}
