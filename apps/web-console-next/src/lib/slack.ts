// KU-6: a Slack channel as Settings shows it. Plain functions, no React.

import { slackName, slackWebhookUrl, type PublicSlackDestination, type SlackDisabledReason } from "@saas/contracts/slack";

const OFF: Record<SlackDisabledReason, string> = {
  webhook_removed: "Off: the webhook was removed in Slack",
  channel_archived: "Off: the channel is archived or gone in Slack",
};

/** The line under a channel's name. */
export function slackStatusText(d: Pick<PublicSlackDestination, "enabled" | "disabledReason" | "lastUsedAt">, ago: (iso: string) => string): string {
  if (!d.enabled) return d.disabledReason ? OFF[d.disabledReason] : "Off";
  return d.lastUsedAt ? `Last message ${ago(d.lastUsedAt).toLowerCase()}` : "Nothing posted yet";
}

/** What is wrong with the form, field by field; a URL may be left empty when one is stored already. */
export function slackFormErrors(form: { name: string; url: string }, hasUrl: boolean): { name?: string; url?: string } {
  const errors: { name?: string; url?: string } = {};
  if (!slackName(form.name)) errors.name = "Give it a name of up to 80 characters, not its URL";
  if (!(hasUrl && form.url.trim() === "") && !slackWebhookUrl(form.url)) errors.url = "It starts with https://hooks.slack.com/services/";
  return errors;
}
