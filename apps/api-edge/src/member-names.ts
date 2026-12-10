// Members by name (KP-6).
//
// `GET /v1/organizations/{org}/members` is answered by membership-worker,
// which knows members as subject ids. Who a subject is belongs to
// identity-worker. membership-worker cannot ask it: identity-worker already
// binds membership-worker (first-workspace provisioning), and a binding the
// other way would make the two a deploy cycle. The edge binds both, so the
// edge composes: after membership has authorized the caller and returned a
// page, the edge asks identity who the users on that page are and adds
// `displayName` and `email` to each member.
//
// Only a 200 from membership is touched, so the names can never reach a
// caller membership refused. Names are an addition, not a dependency: if
// identity cannot be asked, the list is still returned, with nulls.

import type { ListMembersResponse, PublicMember } from "@saas/contracts/membership";
import type { InternalUsersLookupRequest, InternalUsersLookupResponse } from "@saas/contracts/auth";
import { INTERNAL_USERS_LOOKUP_MAX } from "@saas/contracts/auth";

const LOOKUP_URL = "https://identity.internal/v1/internal/identity/users/lookup";

type Named = { displayName: string | null; email: string | null };

async function lookupUsers(
  identity: Fetcher,
  userIds: string[],
  requestId: string,
): Promise<Map<string, Named>> {
  const names = new Map<string, Named>();
  for (let i = 0; i < userIds.length; i += INTERNAL_USERS_LOOKUP_MAX) {
    const body: InternalUsersLookupRequest = { userIds: userIds.slice(i, i + INTERNAL_USERS_LOOKUP_MAX) };
    const res = await identity.fetch(LOOKUP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-request-id": requestId,
        "x-internal-caller": "api-edge",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error("lookup_failed");
    const parsed = (await res.json()) as { data?: InternalUsersLookupResponse };
    for (const user of parsed.data?.users ?? []) {
      if (typeof user?.id !== "string") continue;
      names.set(user.id, {
        displayName: typeof user.displayName === "string" ? user.displayName : null,
        email: typeof user.email === "string" ? user.email : null,
      });
    }
  }
  return names;
}

/**
 * The members response with each member named. `downstream` must be
 * membership-worker's answer to the members list; anything but a well-formed
 * 200 is returned untouched.
 */
export async function withMemberNames(
  downstream: Response,
  identity: Fetcher,
  requestId: string,
): Promise<Response> {
  if (downstream.status !== 200) return downstream;

  const text = await downstream.text();
  const passthrough = () => new Response(text, { status: downstream.status, headers: downstream.headers });

  let envelope: { data?: ListMembersResponse; meta?: unknown };
  try {
    envelope = JSON.parse(text) as typeof envelope;
  } catch {
    return passthrough();
  }
  const members = envelope.data?.members;
  if (!Array.isArray(members)) return passthrough();

  const userIds = [...new Set(members.filter((m) => m.subjectType === "user").map((m) => m.subjectId))];
  let names = new Map<string, Named>();
  if (userIds.length > 0) {
    try {
      names = await lookupUsers(identity, userIds, requestId);
    } catch {
      // Identity is unreachable or answered badly: the list goes out unnamed.
      names = new Map();
    }
  }

  const named: PublicMember[] = members.map((m) => {
    const who = m.subjectType === "user" ? names.get(m.subjectId) : undefined;
    return { ...m, displayName: who?.displayName ?? null, email: who?.email ?? null };
  });

  const headers = new Headers(downstream.headers);
  headers.delete("content-length");
  return new Response(JSON.stringify({ ...envelope, data: { ...envelope.data, members: named } }), {
    status: 200,
    headers,
  });
}
