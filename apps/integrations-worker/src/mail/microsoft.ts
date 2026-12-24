// Outlook and Microsoft 365, to send with (keeper-followup KX-3): `Mail.Send`
// and Graph's sendMail, which keeps a copy in the member's Sent Items.

import { MICROSOFT_MAIL_SCOPE } from "@saas/contracts/mail";
import { buildMicrosoftAuthorizeUrl, microsoftCalendar } from "../calendar/microsoft.js";
import type { OAuthClient } from "../calendar/provider.js";
import { sendRequest, type MailProvider } from "./provider.js";

export const GRAPH_SEND_URL = "https://graph.microsoft.com/v1.0/me/sendMail";
const REQUESTED_SCOPE = `openid email profile offline_access ${MICROSOFT_MAIL_SCOPE}`;
const FORBIDDEN: ReadonlySet<string> = new Set(["ErrorAccessDenied", "AccessDenied", "Authorization_RequestDenied"]);
const LIMITS: ReadonlySet<string> = new Set(["ErrorExceededMessageLimit", "ErrorMessageSubmissionBlocked", "ApplicationThrottled"]);

export function microsoftMail(client: OAuthClient): MailProvider {
  // The token endpoint is the same, and what it answers for is in the code or the refresh token.
  const { exchangeCode, refresh } = microsoftCalendar(client, REQUESTED_SCOPE);
  return {
    id: "microsoft",
    company: "Microsoft",
    authorizeUrl: (state, codeChallenge) => buildMicrosoftAuthorizeUrl(client, state, codeChallenge, REQUESTED_SCOPE),
    exchangeCode,
    refresh,
    // Microsoft may name none when it granted what was asked for.
    canSend: (scopes) => scopes === null || scopes.some((s) => s.toLowerCase().replace(/^https:\/\/graph\.microsoft\.com\//, "") === "mail.send"),
    // The name one signs in with is nearly always the mailbox's address; `email` can be anything an administrator wrote.
    address: (claims) => (typeof claims.preferred_username === "string" && claims.preferred_username.includes("@") ? claims.preferred_username : claims.email),
    send: (fetchImpl, accessToken, mail) =>
      sendRequest(
        fetchImpl,
        GRAPH_SEND_URL,
        accessToken,
        {
          // Named, so that Graph refuses rather than sends from another address than the member was shown.
          message: { from: { emailAddress: { address: mail.from } }, subject: mail.subject, body: { contentType: "Text", content: mail.body }, toRecipients: mail.to.map((address) => ({ emailAddress: { address } })) },
          saveToSentItems: true,
        },
        (_status, reason) => (LIMITS.has(reason) ? "limit" : FORBIDDEN.has(reason) ? "forbidden" : "refused"),
      ),
  };
}
