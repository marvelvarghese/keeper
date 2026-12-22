// keeper-teams KT-6: joining a workspace through membership-worker, and what
// an email's domain says about it.

import { SSO_ERROR_CODES, type InternalJoinRequest, type InternalJoinResponse } from "@saas/contracts/sso";
import type { OrgDomain, SsoRepository } from "@saas/db/identity";
import type { Env } from "../env.js";
import { errorResponse } from "../http.js";
import { domainOf } from "./domains.js";

/** Null when membership-worker gave no usable answer. */
export async function joinWorkspace(env: Env, requestId: string, input: InternalJoinRequest): Promise<InternalJoinResponse | null> {
  if (!env.MEMBERSHIP_WORKER) return null;
  try {
    const res = await env.MEMBERSHIP_WORKER.fetch("http://membership-worker/v1/internal/membership/members", {
      method: "POST",
      headers: { "content-type": "application/json", "x-request-id": requestId, "x-internal-caller": "identity-worker" },
      body: JSON.stringify(input),
    });
    if (!res.ok) return null;
    const data = ((await res.json()) as { data?: InternalJoinResponse }).data;
    return data?.outcome && data.organization ? data : null;
  } catch {
    return null;
  }
}

/** Whether this email may sign in only through its workspace's identity provider. Throws when that cannot be read. */
export async function ssoRequired(sso: SsoRepository, email: string): Promise<boolean> {
  const domain = domainOf(email);
  if (!domain) return false;
  const found = await sso.forDomain(domain);
  if (!found.ok) throw new Error("Could not read the email's domain");
  return found.value?.domain.requireSso ?? false;
}

/** What a way of signing in that such an email cannot use answers. */
export const ssoRequiredResponse = (requestId: string): Response =>
  errorResponse(SSO_ERROR_CODES.REQUIRED, "Your workspace signs in through its identity provider", 403, requestId);

/**
 * The domain that lets this email into its workspace without an invitation.
 * Not one that requires SSO: there, signing in through the provider is what
 * lets a person in, and this is somebody who came another way.
 */
export async function joinableDomain(sso: SsoRepository, email: string): Promise<OrgDomain | null> {
  const name = domainOf(email);
  const found = name ? await sso.forDomain(name) : null;
  if (!found) return null;
  if (!found.ok) throw new Error("Could not read the email's domain");
  const domain = found.value?.domain;
  return domain?.autoJoin && !domain.requireSso ? domain : null;
}
