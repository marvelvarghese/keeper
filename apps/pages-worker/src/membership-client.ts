import type { LookupGroupsResponse } from "@saas/contracts/membership";
import type { AuthorizationContextResponse, MembershipFact } from "@saas/contracts/policy";

export type MembershipContextResult =
  | { ok: true; memberships: MembershipFact[]; /** KT-4: the subject's groups, `grp_…`. */ groups: string[] }
  | { ok: false };

export async function fetchAuthorizationContext(
  membershipWorker: Fetcher,
  subjectId: string,
  subjectType: string,
  orgId: string,
  requestId: string,
): Promise<MembershipContextResult> {
  let response: Response;
  try {
    response = await membershipWorker.fetch(
      "http://membership-worker/v1/internal/membership/authorization-context",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-request-id": requestId,
        },
        body: JSON.stringify({
          subject: { type: subjectType, id: subjectId },
          orgId,
        }),
      },
    );
  } catch {
    return { ok: false };
  }

  if (!response.ok) {
    return { ok: false };
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    return { ok: false };
  }

  if (!parsed || typeof parsed !== "object" || !("data" in parsed)) {
    return { ok: false };
  }

  const data = (parsed as { data: unknown }).data;
  if (!data || typeof data !== "object" || !("memberships" in data)) {
    return { ok: false };
  }

  const typed = data as AuthorizationContextResponse;
  if (!Array.isArray(typed.memberships)) {
    return { ok: false };
  }

  // An older membership-worker says nothing of groups: the caller is in none.
  const groups = Array.isArray(typed.groups) ? typed.groups.filter((g): g is string => typeof g === "string") : [];
  return { ok: true, memberships: typed.memberships, groups };
}

/** At most this many a call (membership-worker's handlers/groups.ts). */
const LOOKUP_MAX = 500;

/** KT-4: the ones of these groups that exist, with how many people are in each; null when membership-worker cannot say. */
export async function lookupGroups(membershipWorker: Fetcher, orgId: string, groupIds: readonly string[], requestId: string): Promise<LookupGroupsResponse["groups"] | null> {
  const found: LookupGroupsResponse["groups"] = [];
  for (let i = 0; i < groupIds.length; i += LOOKUP_MAX) {
    const some = await lookupSome(membershipWorker, orgId, groupIds.slice(i, i + LOOKUP_MAX), requestId);
    if (!some) return null;
    found.push(...some);
  }
  return found;
}

async function lookupSome(membershipWorker: Fetcher, orgId: string, groupIds: readonly string[], requestId: string): Promise<LookupGroupsResponse["groups"] | null> {
  try {
    const response = await membershipWorker.fetch("https://membership.internal/v1/internal/membership/groups/lookup", {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": requestId, "x-internal-caller": "pages-worker" },
      body: JSON.stringify({ orgId, groupIds }),
    });
    if (!response.ok) return null;
    const { data } = (await response.json()) as { data?: Partial<LookupGroupsResponse> };
    return Array.isArray(data?.groups) ? data.groups : null;
  } catch {
    return null;
  }
}
