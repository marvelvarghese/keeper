// keeper-automation KU-6 (design §5.1): Slack channels, each by the
// incoming-webhook URL Slack made for it. The URL is a secret: whoever holds
// it can post, so it goes in and never comes out.

export const SLACK_LIMITS = {
  /** Channels a workspace holds. */
  perWorkspace: 50,
  name: 80,
} as const;

export type SlackDisabledReason =
  /** Slack answered that the webhook is gone (404). */
  | "webhook_removed"
  /** Slack answered that its channel is gone or archived (410). */
  | "channel_archived";

export interface PublicSlackDestination {
  /** `slk_<32 hex>`. */
  id: string;
  name: string;
  enabled: boolean;
  disabledReason: SlackDisabledReason | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface SlackDestinationInput {
  name: string;
  /** `https://hooks.slack.com/services/T…/B…/…`. */
  url: string;
}

export interface ListSlackDestinationsResponse {
  destinations: PublicSlackDestination[];
}
export interface SlackDestinationResponse {
  destination: PublicSlackDestination;
}
export interface SlackTestResponse {
  destination: PublicSlackDestination;
  sent: boolean;
  /** Why it was not sent, in words. */
  problem: string | null;
}

export const SLACK_DESTINATION_ID_RE = /^slk_[0-9a-f]{32}$/;

const SLACK_URL_RE = /^https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{1,30}\/B[A-Z0-9]{1,30}\/[A-Za-z0-9]{1,100}$/;

/**
 * An incoming-webhook URL, trimmed, or null. By pattern over the whole text,
 * not by parsing: nothing else can make Keeper post anywhere but Slack.
 */
export function slackWebhookUrl(raw: unknown): string | null {
  const url = typeof raw === "string" ? raw.trim() : "";
  return SLACK_URL_RE.test(url) ? url : null;
}

/** What it is called. Never its URL, pasted into the wrong field: a name is shown to everyone. */
export function slackName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.trim() : "";
  return name.length > 0 && name.length <= SLACK_LIMITS.name && !/hooks\.slack\.com/i.test(name) ? name : null;
}
