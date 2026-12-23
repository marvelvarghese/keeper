/** KX-3: a follow-up sent from the member's own Gmail or Outlook. The words, without React. */

import type { FollowUpDraft } from "@saas/contracts/follow-ups";
import { isPlainAddress, type MailNotSentReason, type MailProviderId } from "@saas/contracts/mail";

export const MAIL_NAMES: Record<MailProviderId, string> = { google: "Gmail", microsoft: "Outlook" };
const COMPANY: Record<MailProviderId, string> = { google: "Google", microsoft: "Microsoft" };

/** What a connect to `provider` is remembered under, apart from the calendar's (lib/calendar.ts). */
export const mailConnectKey = (provider: MailProviderId) => `mail-${provider}`;

export function mailRefusal(provider: MailProviderId): string {
  return provider === "microsoft"
    ? "Keeper was not allowed to send. If Microsoft asked for an administrator's approval, your organization has to allow Keeper first."
    : "Keeper was not allowed to send.";
}

/** After disconnecting: what is left to the member, when the provider could not be told. */
export function disconnectedNote(provider: MailProviderId, revoked: boolean): string {
  return revoked ? `${MAIL_NAMES[provider]} disconnected` : `${MAIL_NAMES[provider]} disconnected. To take Keeper off your ${COMPANY[provider]} account's list of apps too, do it there`;
}

/** Why it was not sent, and what to do. The draft is always still there. */
export function notSentText(reason: MailNotSentReason | string | undefined, provider: MailProviderId): string {
  const name = MAIL_NAMES[provider];
  switch (reason) {
    case "not_connected":
    case "reconnect":
      return `Not sent: Keeper can't send from your ${name} any more. Connect it again.`;
    case "account_changed":
      return `Not sent: another ${name} account is connected now. Check who it's from, and send it again.`;
    case "limit":
      return `Not sent: ${COMPANY[provider]} says that's too many for now. Try later, or open it in your mail app.`;
    case "refused":
      return `Not sent: ${COMPANY[provider]} didn't take the message. Check the addresses.`;
    default:
      return `Not sent: ${name} can't be reached right now. Try again in a moment.`;
  }
}

/** Whether connecting again is what helps. */
export const needsConnecting = (reason: string | undefined) => reason === "not_connected" || reason === "reconnect";

/** "gina@x.org", "gina@x.org and tom@x.org", "gina@x.org and 3 others". */
export function peopleLine(to: readonly string[]): string {
  if (to.length <= 2) return to.join(" and ");
  return `${to[0]} and ${to.length - 1} others`;
}

/** What stands in the way of sending it, or null. */
export function cantSendYet(d: Pick<FollowUpDraft, "to" | "body">): string | null {
  if (d.to.length === 0) return "Put in who to send it to first.";
  const odd = d.to.find((a) => !isPlainAddress(a));
  if (odd) return `Keeper can't send to ${odd}: it has letters other than plain ones. Take it out, or open it in your mail app.`;
  if (!d.body.trim()) return "There is no message yet.";
  return null;
}
