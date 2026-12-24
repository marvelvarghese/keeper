// keeper-automation KU-6 (design §5.1): one message to a Slack channel.
//
// The URL is a secret and Slack's answer is somebody else's text, so neither
// is ever in an error, a log or a run's record: only our own words are.

import { slackWebhookUrl } from "@saas/contracts/slack";
import type { SlackDestination, SlackRepository } from "@saas/db/databases";
import type { Env } from "../env.js";
import { openSecret } from "../secret-box.js";

export const SLACK_TIMEOUT_MS = 5_000;
/** Slack's own limit on a section's text is 3,000. */
const TEXT_MAX = 2_900;
const TITLE_MAX = 150;
/** The longest Slack's "wait" is kept to; it asks for a minute at most. */
const HOLD_MAX_S = 300;

export interface SlackMessage {
  text: string;
  /** A link under it. */
  link?: { url: string; title: string };
}

export type SlackResult =
  | { ok: true }
  /** `final`: trying again will not help. `turnedOff`: this message is what turned it off. `unsure`: it may have arrived. */
  | { ok: false; problem: string; final: boolean; turnedOff: boolean; unsure?: true }
  /** Others are waiting to go first. */
  | { ok: false; busy: true };

/** Slack reads `<…>` as a mention or a link; a row's name must not be able to call a channel. */
export function escapeSlack(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…` : s;
}

export function slackPayload(m: SlackMessage): Record<string, unknown> {
  const text = cut(m.text, TEXT_MAX);
  return {
    // What a notification shows.
    text: escapeSlack(text),
    blocks: [
      // Plain text: Slack finds no mention in it, however it is written.
      { type: "section", text: { type: "plain_text", text, emoji: true } },
      ...(m.link ? [{ type: "context", elements: [{ type: "mrkdwn", text: `<${m.link.url}|${escapeSlack(cut(m.link.title, TITLE_MAX)).replace(/\s+/g, " ")}>`, verbatim: true }] }] : []),
    ],
    unfurl_links: false,
    unfurl_media: false,
  };
}

/** Where a destination's URL is sealed to. */
export const slackPlace = (d: Pick<SlackDestination, "id" | "orgId">) => `slack:${d.orgId}:${d.id}`;

const failed = (problem: string, final = false, turnedOff = false): SlackResult => ({ ok: false, problem, final, turnedOff });

const urlOf = async (env: Env, d: SlackDestination): Promise<string | null> => {
  try {
    return slackWebhookUrl(await openSecret(env, slackPlace(d), d.urlEnc));
  } catch {
    return null;
  }
};

/** Posts to `given` at its pace, waiting at most `maxWait` ms for its turn. Turns it off when Slack says it is gone. */
export async function sendToSlack(env: Env, repo: SlackRepository, given: SlackDestination, message: SlackMessage, maxWait: number): Promise<SlackResult> {
  let d = given;
  const wait = await repo.book(d.orgId, d.id, Date.now(), maxWait);
  if (wait === null) return { ok: false, busy: true };
  if (wait > 0) {
    await (env.SLEEP ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms))))(wait);
    // Removed, or given another URL, while this one waited.
    const now = await repo.get(d.orgId, d.id);
    if (!now) return failed("The channel was removed from Settings", true);
    d = now;
  }
  const url = await urlOf(env, d);
  if (!url) return failed("Its URL could not be read");

  let response: Response;
  try {
    response = await (env.SLACK_FETCH ?? fetch)(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(slackPayload(message)),
      redirect: "manual",
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
    await response.body?.cancel();
  } catch {
    return { ok: false, problem: "Slack did not answer", final: false, turnedOff: false, unsure: true };
  }
  const at = new Date().toISOString();
  if (response.ok) {
    // Only its record: failing here would post the message again.
    await repo.used(d.orgId, d.id, d.urlEnc, at).catch(() => undefined);
    return { ok: true };
  }
  if (response.status === 404 || response.status === 410) {
    const reason = response.status === 404 ? "webhook_removed" : "channel_archived";
    const turnedOff = await repo.disable(d.orgId, d.id, d.urlEnc, reason, at);
    return failed(reason === "webhook_removed" ? "Slack says this webhook was removed" : "Slack says this channel is archived or gone", true, turnedOff);
  }
  if (response.status === 429) {
    const seconds = Number(response.headers.get("retry-after"));
    await repo.holdUntil(d.orgId, d.id, d.urlEnc, Date.now() + Math.min(seconds > 0 ? seconds : 30, HOLD_MAX_S) * 1000);
    return failed("Slack asked to wait");
  }
  if (response.status === 403) return failed("Slack does not let this webhook post", true);
  // Said of the message itself, which will be no different next time.
  return failed(`Slack answered ${response.status}`, response.status >= 400 && response.status < 500 && response.status !== 408);
}
