import { ORGANIZATION_NAME_MAX, ORGANIZATION_NAME_MIN } from "@saas/contracts/membership";

// A workspace name is shown in the sidebar, in member lists and in the
// Subject of invitation emails. Control characters (C0, DEL and C1 — which
// include CR, LF and NEL) and the bidi embedding, override and isolate
// controls have no business in it: the first can break a header line, the
// second can make a name read as something it is not.
const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;

export const ORGANIZATION_NAME_LENGTH_MESSAGE =
  `Must be between ${String(ORGANIZATION_NAME_MIN)} and ${String(ORGANIZATION_NAME_MAX)} characters`;
export const ORGANIZATION_NAME_CHARACTERS_MESSAGE = "Must not contain control or text-direction characters";

export type OrganizationNameResult =
  | { ok: true; name: string }
  | { ok: false; message: string };

/**
 * The one rule for a workspace name, on create and on rename: a string with
 * no control or bidi characters, whose whitespace runs collapse to one space
 * and whose ends are trimmed, and whose length after that is within bounds.
 * On success `name` is the normalized form to store.
 */
export function validateOrganizationName(raw: unknown): OrganizationNameResult {
  if (typeof raw !== "string") return { ok: false, message: ORGANIZATION_NAME_LENGTH_MESSAGE };
  if (FORBIDDEN.test(raw)) return { ok: false, message: ORGANIZATION_NAME_CHARACTERS_MESSAGE };
  const name = raw.replace(/\s+/gu, " ").trim();
  if (name.length < ORGANIZATION_NAME_MIN || name.length > ORGANIZATION_NAME_MAX) {
    return { ok: false, message: ORGANIZATION_NAME_LENGTH_MESSAGE };
  }
  return { ok: true, name };
}
