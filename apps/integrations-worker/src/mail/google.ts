// Gmail, to send with (keeper-followup KX-3). The scope is `gmail.send`: it
// cannot read, search or list, nor see the drafts of the mailbox.

import { GOOGLE_MAIL_SCOPE } from "@saas/contracts/mail";
import { buildGoogleAuthorizeUrl, exchangeGoogleCode, refreshGoogleToken } from "../calendar/google.js";
import type { OAuthClient } from "../calendar/provider.js";
import { sendRequest, type Mail, type MailProvider } from "./provider.js";

export const GMAIL_SEND_URL = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
const LIMITS: ReadonlySet<string> = new Set(["rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded", "quotaExceeded"]);

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** RFC 2047: in base64 whatever it is, so that nothing in it can end the header. */
function encodedSubject(subject: string): string {
  // An encoded word may not be empty.
  if (subject === "") return "";
  const encoder = new TextEncoder();
  const words: string[] = [];
  let bytes: number[] = [];
  for (const character of subject) {
    const more = encoder.encode(character);
    // 45 bytes are 60 characters, and an encoded word may be 75.
    if (bytes.length + more.length > 45) {
      words.push(base64(Uint8Array.from(bytes)));
      bytes = [];
    }
    bytes.push(...more);
  }
  words.push(base64(Uint8Array.from(bytes)));
  return words.map((w) => `=?UTF-8?B?${w}?=`).join("\r\n ");
}

/** The message as RFC 5322 has it. The addresses are single ones of plain characters: whoever calls has checked. */
export function mimeMessage(mail: Mail): string {
  const body = base64(new TextEncoder().encode(mail.body.replace(/\r\n?|\n/g, "\r\n")));
  return [
    `From: ${mail.from}`,
    `To: ${mail.to.join(",\r\n ")}`,
    `Subject: ${encodedSubject(mail.subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    ...(body.match(/.{1,76}/g) ?? []),
    "",
  ].join("\r\n");
}

export function googleMail(client: OAuthClient): MailProvider {
  return {
    id: "google",
    company: "Google",
    authorizeUrl: (state, codeChallenge) => buildGoogleAuthorizeUrl(client, state, codeChallenge, `openid email ${GOOGLE_MAIL_SCOPE}`),
    exchangeCode: (fetchImpl, code, codeVerifier, now) => exchangeGoogleCode(fetchImpl, client, code, codeVerifier, now),
    refresh: (fetchImpl, refreshToken, now) => refreshGoogleToken(fetchImpl, client, refreshToken, now),
    canSend: (scopes) => scopes?.includes(GOOGLE_MAIL_SCOPE) ?? false,
    address: (claims) => claims.email,
    send: (fetchImpl, accessToken, mail) =>
      sendRequest(fetchImpl, GMAIL_SEND_URL, accessToken, { raw: btoa(mimeMessage(mail)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") }, (status, reason) =>
        LIMITS.has(reason) ? "limit" : status === 403 ? "forbidden" : "refused",
      ),
  };
}
