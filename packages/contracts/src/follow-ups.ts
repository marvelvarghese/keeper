/**
 * KX-2 (keeper-followup design §2): the message that follows a meeting, drafted
 * from a page's notes. A draft is its member's alone and no part of the page.
 * Nothing sends it: the member copies it or opens it in their mail app.
 */

export const FOLLOW_UP_LIMITS = {
  subject: 200,
  body: 20_000,
  recipients: 50,
  /** Days a draft is kept. */
  days: 30,
} as const;

export interface FollowUpDraft {
  /** `fup_<32 hex>` */
  id: string;
  /** `pg_<32 hex>`: the page it was written from. */
  pageId: string;
  /** The addresses the member put in. */
  to: string[];
  subject: string;
  /** Plain text. */
  body: string;
  /** `plain`: put together from the notes without a model. */
  source: "model" | "plain";
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

/** Someone the member may add. Only from their own calendar event, and never added for them. */
export interface FollowUpSuggestion {
  name: string | null;
  email: string;
}

/** `GET …/follow-ups?pageId=pg_…`: the member's draft of that page, if there is one. */
export interface GetFollowUpResponse {
  draft: FollowUpDraft | null;
  suggestions: FollowUpSuggestion[];
}

/** `POST …/follow-ups`: writes one, in place of the draft the member had of that page. */
export interface CreateFollowUpRequest {
  pageId: string;
  /** What the member signs with. */
  name?: string;
  /** Put it together without a model. So it is anyway where there is none, or AI notes are off. */
  plain?: boolean;
}

export interface FollowUpResponse {
  draft: FollowUpDraft;
}

/** `PATCH …/follow-ups/{id}`. */
export interface UpdateFollowUpRequest {
  to?: string[];
  subject?: string;
  body?: string;
}

export const FOLLOW_UP_ERROR_CODES = {
  /** 422: the page has no text to write from. */
  NOTHING_TO_WRITE_FROM: "nothing_to_write_from",
  /** 502: the model failed or refused. Ask again, or with `plain`. */
  FOLLOW_UP_FAILED: "follow_up_failed",
} as const;

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[^\s@<>()[\]\\,;:"]{1,190}\.[^\s@<>()[\]\\,;:".]{2,63}$/;

/** One address and nothing else: no name, no list, no line break. */
export function isEmailAddress(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254 && EMAIL_RE.test(value);
}
