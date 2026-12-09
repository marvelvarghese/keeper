/**
 * Sign-in, in words. One short line per way it can fail. Dependency-free.
 */

export const CODE_LENGTH = 6;

/** What was typed or pasted into the code field, reduced to its digits. */
export function normalizeCode(raw: string): string {
  return raw.replace(/\D+/g, "").slice(0, CODE_LENGTH);
}

export interface ErrorLike {
  code: string;
  message: string;
}

/** The line under the field when a sign-in request fails. */
export function signInErrorMessage(error: ErrorLike, step: "email" | "code"): string {
  switch (error.code) {
    case "network_error":
      return "Couldn't connect. Check your connection and try again.";
    case "rate_limited":
      return "Too many attempts. Wait a minute and try again.";
    case "validation_failed":
    case "validation_error":
      return step === "email" ? "Enter a valid email address." : "Enter the six-digit code.";
    case "internal_error":
      return "Something went wrong. Try again.";
    default:
      // The identity worker's own sentence ("Invalid or expired code", …).
      return error.message || "Something went wrong. Try again.";
  }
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
};

/** The line the callback screen shows for an OAuth error code. */
export function oauthErrorMessage(code: string | null | undefined): string {
  return (code && OAUTH_ERRORS[code]) || "Something went wrong. Try again.";
}
