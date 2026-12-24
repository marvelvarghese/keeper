export interface Env {
  PLATFORM_DB?: D1Database;
  MEMBERSHIP_WORKER?: Fetcher;
  POLICY_WORKER?: Fetcher;
  BILLING_WORKER?: Fetcher;
  PROJECTS_WORKER?: Fetcher;
  /** KU-7: told which pull requests changed, for the database rows that point at them. */
  PAGES_WORKER?: Fetcher;
  ENVIRONMENT: string;

  // ── Per-environment secrets (wrangler secret put; never vars) ──
  // All optional until the GitHub App is registered for the environment
  // (saas-integrations risks-and-open-questions.md D1). The worker stays
  // dormant — health-only — while they are unset.

  /** Hex-encoded 256-bit key for installation-token-cache encryption (AES-256-GCM). */
  SECRET_ENCRYPTION_KEY?: string;
  /** HMAC key for the signed single-use connect-flow state. */
  INTEGRATIONS_STATE_SECRET?: string;
  /** GitHub App identity (per environment). */
  GITHUB_APP_ID?: string;
  /** PEM-encoded RS256 private key for App JWT minting. */
  GITHUB_APP_PRIVATE_KEY?: string;
  /** HMAC secret GitHub signs inbound webhook deliveries with. */
  GITHUB_APP_WEBHOOK_SECRET?: string;
  /**
   * The App's OAuth client. Completing a connect exchanges the install
   * redirect's code for a user token to check who installed (KU-9), so the
   * App must have "Request user authorization (OAuth) during installation"
   * on, and its callback URL must be `{edge}/ingress/github/setup`.
   */
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  /** GitHub App slug, used to build the public install URL. */
  GITHUB_APP_SLUG?: string;

  // ── Calendar (keeper-meetings KG-15, KG-16) ──
  // A provider whose client is unset answers 503 `calendar_not_configured`
  // and the app hides it. SECRET_ENCRYPTION_KEY and INTEGRATIONS_STATE_SECRET above
  // are needed too.

  /** The Google OAuth client for Calendar (a var: client ids are public). */
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  /** Its secret (a runtime secret, read by name). */
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  /** The Microsoft Entra app registration's application (client) id (KG-16). */
  MICROSOFT_CALENDAR_CLIENT_ID?: string;
  /** Its client secret's value (a runtime secret, read by name). It expires: Entra allows 24 months at most. */
  MICROSOFT_CALENDAR_CLIENT_SECRET?: string;
  /** The public API origin a provider redirects to: `{this}/ingress/calendar/{provider}/callback`. */
  CALENDAR_OAUTH_REDIRECT_BASE_URL?: string;
  // ── Mail, to send with (keeper-followup KX-3) ──
  // Off while a provider's client is unset: it is then not offered. The
  // redirect is `{CALENDAR_OAUTH_REDIRECT_BASE_URL}/ingress/mail/{provider}/callback`.

  GOOGLE_MAIL_CLIENT_ID?: string;
  GOOGLE_MAIL_CLIENT_SECRET?: string;
  MICROSOFT_MAIL_CLIENT_ID?: string;
  MICROSOFT_MAIL_CLIENT_SECRET?: string;

  /** Comma-separated app origins the callback may send the browser back to (the GitHub connect uses the same list, KU-9). */
  CALENDAR_APP_ORIGINS?: string;
}
