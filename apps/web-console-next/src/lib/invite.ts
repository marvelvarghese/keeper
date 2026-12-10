/**
 * The invitation screen as data: what `/invite/<token>` shows for each thing
 * the API can say about an invitation, and for each way joining can fail.
 * One calm line each. Dependency-free.
 */

export interface InvitePreviewLike {
  organizationId: string;
  organizationName: string;
  emailHint: string;
  emailMatches: boolean;
  status: string;
}

export interface ErrorLike {
  code: string;
  message?: string;
}

export type InviteView =
  /** Still asking the API. */
  | { kind: "loading" }
  /** The person may join: a heading and one button. */
  | { kind: "join"; organizationId: string; organizationName: string }
  /** Nothing to join: one line, and where "Home" should lead. */
  | { kind: "closed"; heading: string; line: string; organizationId: string | null }
  /** The request itself failed; it can be tried again. */
  | { kind: "retry"; line: string };

const GONE = "This invitation is no longer valid.";

/** The screen for a token, the API's answer to it, and whether that is still loading. */
export function inviteView(input: {
  tokenValid: boolean;
  loading: boolean;
  preview: InvitePreviewLike | null;
  error: ErrorLike | null;
}): InviteView {
  const { tokenValid, loading, preview, error } = input;
  if (!tokenValid) {
    return { kind: "closed", heading: "Invitation", line: "This invitation link isn't valid.", organizationId: null };
  }
  if (preview) {
    const heading = `Join ${preview.organizationName}`;
    const organizationId = preview.organizationId;
    switch (preview.status) {
      case "pending":
        return preview.emailMatches
          ? { kind: "join", organizationId, organizationName: preview.organizationName }
          : {
              kind: "closed",
              heading,
              line: `This invitation was sent to a different email (${preview.emailHint}).`,
              organizationId: null,
            };
      case "expired":
        return { kind: "closed", heading, line: "This invitation has expired.", organizationId: null };
      case "revoked":
        return { kind: "closed", heading, line: "This invitation was revoked.", organizationId: null };
      case "accepted":
        return {
          kind: "closed",
          heading: preview.organizationName,
          line: "You've already joined this workspace.",
          organizationId,
        };
      default:
        return { kind: "closed", heading, line: GONE, organizationId: null };
    }
  }
  if (error) {
    if (error.code === "not_found" || error.code === "validation_failed") {
      return { kind: "closed", heading: "Invitation", line: GONE, organizationId: null };
    }
    if (error.code === "rate_limited") {
      return { kind: "retry", line: "Too many attempts. Wait a minute and try again." };
    }
    return { kind: "retry", line: "Couldn't load the invitation." };
  }
  return loading ? { kind: "loading" } : { kind: "retry", line: "Couldn't load the invitation." };
}

export type JoinFailure =
  /** Nothing more to do here: one line and a way Home. */
  | { kind: "closed"; line: string; alreadyMember: boolean }
  /** Worth another press of the button. */
  | { kind: "retry"; line: string };

/** What to say when `POST …/invitations/accept` is refused. */
export function joinFailure(error: ErrorLike): JoinFailure {
  switch (error.code) {
    // Expired, revoked, used, or meant for another address: the API does not
    // say which to somebody it will not let in.
    case "not_found":
      return { kind: "closed", line: GONE, alreadyMember: false };
    case "conflict":
      return { kind: "closed", line: "You're already a member of this workspace.", alreadyMember: true };
    case "precondition_failed":
      // A plan's member limit: the API's sentence is the reason.
      return { kind: "closed", line: error.message || "This workspace can't take another member.", alreadyMember: false };
    case "rate_limited":
      return { kind: "retry", line: "Too many attempts. Wait a minute and try again." };
    case "network_error":
      return { kind: "retry", line: "Couldn't connect. Check your connection and try again." };
    default:
      return { kind: "retry", line: "Couldn't join. Try again." };
  }
}
