// integrations-worker over the INTEGRATIONS_WORKER service binding: one message
// from the member's own mail (KX-3). It holds the token; this side the draft.

import { MAIL_NOT_SENT_REASONS, MAIL_SEND_PATH, type SendMailRequest, type SendMailResponse } from "@saas/contracts/mail";
import type { ActorContext } from "./authz.js";

/** Longer than integrations-worker's own waits together, and less than SENDING_STALE_MS. */
const TIMEOUT_MS = 90_000;

/** Asked once. Whatever is not one of its answers may have come after it sent: that is not known. */
export async function sendMail(integrations: Fetcher, actor: ActorContext, requestId: string, mail: SendMailRequest): Promise<SendMailResponse> {
  try {
    const response = await integrations.fetch(`https://integrations.internal${MAIL_SEND_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-caller": "meetings-worker", "x-request-id": requestId, "x-actor-subject-id": actor.subjectId, "x-actor-subject-type": actor.subjectType },
      body: JSON.stringify(mail),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return { outcome: "unknown" };
    const { data } = (await response.json()) as { data?: SendMailResponse };
    if (data?.outcome === "sent") return { outcome: "sent" };
    if (data?.outcome === "not_sent" && MAIL_NOT_SENT_REASONS.includes(data.reason)) return { outcome: "not_sent", reason: data.reason };
    return { outcome: "unknown" };
  } catch {
    return { outcome: "unknown" };
  }
}
