// keeper-followup KX-3 (design §3): a member's own Gmail or Outlook, to send a
// follow-up they have read and pressed Send on. Nothing else is sent.
//
// A connection of its own, apart from the calendar's (calendar.ts), asked for
// the first time it is wanted: another consent, another token, and the scope to
// send and no other. Keeper can read no mail. With it goes `openid email`,
// which says whose account it is, so that Send can show the address.
//
//   GET    /v1/organizations/{org}/integrations/mail
//   POST   /v1/organizations/{org}/integrations/mail/{provider}/connect
//   POST   /v1/organizations/{org}/integrations/mail/{provider}/complete
//   DELETE /v1/organizations/{org}/integrations/mail/{provider}
//   GET    /ingress/mail/{provider}/callback
//
// The flow is the calendar's, word for word. A provider whose client is not
// set up is not in `available`, and the app then offers nothing.

import type { CompleteCalendarRequest, ConnectCalendarRequest, ConnectCalendarResponse } from "./calendar.js";

export const MAIL_PROVIDERS = ["google", "microsoft"] as const;
export type MailProviderId = (typeof MAIL_PROVIDERS)[number];

export function isMailProvider(value: unknown): value is MailProviderId {
  return typeof value === "string" && (MAIL_PROVIDERS as readonly string[]).includes(value);
}

/** Send, and nothing broader, ever: no reading, no drafts in the mailbox. */
export const GOOGLE_MAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const MICROSOFT_MAIL_SCOPE = "https://graph.microsoft.com/Mail.Send";

export function mailCallbackPath(provider: MailProviderId): string {
  return `/ingress/mail/${provider}/callback`;
}

/** Where the provider's redirect lands in the app (code and state in the fragment). */
export const MAIL_CONNECTED_PATH = "/mail/connected";

/** What the app sees of a connection. Never a token. */
export interface PublicMailAccount {
  provider: MailProviderId;
  /** `pending` while the consent window is open. */
  status: "pending" | "active";
  /** What a message is sent from. */
  address: string | null;
  connectedAt: string | null;
}

export interface ListMailAccountsResponse {
  accounts: PublicMailAccount[];
  /** Providers this deployment can connect. */
  available: MailProviderId[];
}

export type ConnectMailRequest = ConnectCalendarRequest;
export type ConnectMailResponse = ConnectCalendarResponse;
export type CompleteMailRequest = CompleteCalendarRequest;
export interface CompleteMailResponse {
  account: PublicMailAccount;
}

export interface DisconnectMailResponse {
  disconnected: boolean;
  /**
   * The provider ended the permission too. False for Microsoft, which has no
   * way to be asked, and where the same Google permission still serves another
   * connection. Keeper's copy is deleted either way.
   */
  revoked: boolean;
}

// ── Between workers ─────────────────────────────────────────

/** meetings-worker to integrations-worker, over its binding. The edge has no route to it. */
export const MAIL_SEND_PATH = "/v1/internal/mail/send";

export interface SendMailRequest {
  /** `org_…` */
  orgId: string;
  provider: MailProviderId;
  /** The address the member was shown. Another one connected since sends nothing. */
  from: string;
  to: string[];
  subject: string;
  /** Plain text. */
  body: string;
}

/** Why it was certainly not sent. */
export const MAIL_NOT_SENT_REASONS = ["not_connected", "reconnect", "account_changed", "limit", "refused", "unavailable"] as const;
export type MailNotSentReason = (typeof MAIL_NOT_SENT_REASONS)[number];

export type SendMailResponse =
  | { outcome: "sent" }
  | { outcome: "not_sent"; reason: MailNotSentReason }
  /** The provider was asked and did not say. It may have been sent. */
  | { outcome: "unknown" };

/** What a mail header takes without more ado. */
export function isPlainAddress(address: string): boolean {
  return /^[\x21-\x7e]+$/.test(address);
}
