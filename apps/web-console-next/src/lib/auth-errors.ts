/**
 * Sign-in, in words. One short line per way it can fail. Dependency-free.
 */

/** KR-14: a code's length where the API doesn't say it. It says 6 or 8. */
export const CODE_LENGTH = 6;

/** What was typed or pasted into the code field, reduced to its digits. */
export function normalizeCode(raw: string, length: number = CODE_LENGTH): string {
  return raw.replace(/\D+/g, "").slice(0, length);
}

/** Said when the field holds fewer digits than the code has. */
export function enterTheCode(length: number = CODE_LENGTH): string {
  return `Enter the ${length === 8 ? "eight" : "six"}-digit code.`;
}

export interface ErrorLike {
  code: string;
  message: string;
}

const SSO_REQUIRED = "Your workspace signs in through its identity provider, which isn't available right now. Try again, or ask an admin of the workspace.";

/** The line under the field when a sign-in request fails. */
export function signInErrorMessage(error: ErrorLike, step: "email" | "code", codeLength: number = CODE_LENGTH): string {
  switch (error.code) {
    case "network_error":
      return "Couldn't connect. Check your connection and try again.";
    case "rate_limited":
      return "Too many attempts. Wait a minute and try again.";
    case "validation_failed":
    case "validation_error":
      return step === "email" ? "Enter a valid email address." : enterTheCode(codeLength);
    case "internal_error":
      return "Something went wrong. Try again.";
    case "sso_required":
      return SSO_REQUIRED;
    default:
      // The identity worker's own sentence ("Invalid or expired code", …).
      return error.message || "Something went wrong. Try again.";
  }
}

/** KR-13: whether the code can't be used any more, so only a new one will do. */
export function needsNewCode(error: ErrorLike): boolean {
  return error.code === "precondition_failed";
}

// The `error` codes the identity worker's OAuth callback may put in the URL
// fragment.
const OAUTH_ERRORS: Record<string, string> = {
  access_denied: "Sign-in was cancelled.",
  email_required: "That account has no email address. Use an email code instead.",
  email_unverified: "That account's email isn't verified. Use an email code instead.",
  exchange_failed: "The provider didn't finish signing you in. Try again.",
  identity_failed: "The provider didn't share your profile. Try again.",
  missing_code: "The provider didn't finish signing you in. Try again.",
  provider_unavailable: "That way of signing in isn't available right now.",
  not_started_here: "This sign-in didn't start in this tab, so it wasn't used. Log in again.",
  // KT-6: a workspace's own identity provider.
  sso_unavailable: "Your workspace's sign-in isn't available right now. Try again, or ask an admin of the workspace.",
  sso_failed: "Your identity provider didn't sign you in, or its answer couldn't be trusted. Try again.",
  sso_expired: "That took too long. Try again.",
  sso_email_missing: "Your identity provider didn't share your email. Ask an admin of the workspace.",
  sso_email_unverified: "Your identity provider didn't say that your email is confirmed. Ask an admin of the workspace.",
  sso_email_domain: "Your identity provider gave an email that isn't at one of the workspace's domains.",
  sso_required: SSO_REQUIRED,
};

/** After these, an email code may still work: a workspace does not have to require its provider. */
export function offersEmailCode(code: string | null | undefined): boolean {
  return !!code && code.startsWith("sso_") && code !== "sso_required";
}

/** The line the callback screen shows for an OAuth error code. */
export function oauthErrorMessage(code: string | null | undefined): string {
  return (code && OAUTH_ERRORS[code]) || "Something went wrong. Try again.";
}
