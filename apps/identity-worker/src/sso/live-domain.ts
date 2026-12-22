// keeper-teams KT-6 (review): domains change hands, so having proved one once is
// not enough. A verified domain's TXT record is looked up again about once a
// day, by whichever sign-in first finds that due; there is no timer. A record
// that stays gone for GRACE_MS ends the verification, and so does another
// workspace proving the domain while it is gone (sso-admin.ts).

import { eventWithAuditStatements, EVENT_PARAMS } from "@saas/db/events";
import type { DomainSignIn, OrgDomain, SsoRepository } from "@saas/db/identity";
import { hasTxtRecord, recordValue } from "./domains.js";

const HOUR = 60 * 60 * 1000;
export const CHECK_MS = 24 * HOUR;
/** Sooner after a look that found nothing, or that DNS did not answer. */
const AGAIN_MS = HOUR;
/** Long enough for somebody to put back a record they removed by mistake. */
export const GRACE_MS = 3 * 24 * HOUR;

/** Whose this domain is now, with their active connection. Throws when that cannot be read. */
export async function liveDomain(sso: SsoRepository, domain: string): Promise<DomainSignIn | null> {
  const found = await sso.forDomain(domain);
  if (!found.ok) throw new Error("Could not read the email's domain");
  const d = found.value?.domain;
  const now = new Date();
  if (!d || (d.checkAt && d.checkAt > now)) return found.value;
  const after = (ms: number) => new Date(now.getTime() + ms);
  // One look at a time; the others go by what was known.
  const mine = await sso.claimCheck(d, after(AGAIN_MS));
  if (!mine.ok || !mine.value) return found.value;
  const there = await hasTxtRecord(d.domain, recordValue(d.token));
  if (there === true) await sso.noteRecord(d, null, after(CHECK_MS));
  else if (there === false && !d.missingSince) await sso.noteRecord(d, now, after(AGAIN_MS));
  else if (there === false && now.getTime() - d.missingSince!.getTime() >= GRACE_MS && (await lapse(sso, d))) return null;
  return found.value;
}

/** Ends a domain's verification, and tells its workspace's audit log. False when that could not be written, or it has changed since. */
export async function lapse(sso: SsoRepository, d: OrgDomain): Promise<boolean> {
  const at = new Date();
  const event = {
    id: crypto.randomUUID(),
    type: "email_domain.lapsed",
    version: 1,
    source: "identity-worker",
    occurredAt: at,
    actorType: "system",
    actorId: "identity-worker",
    orgId: d.orgId,
    subjectKind: "email_domain",
    subjectId: d.id,
    subjectName: d.domain,
    requestId: crypto.randomUUID(),
    payload: { orgId: `org_${d.orgId.replace(/-/g, "")}`, id: d.id },
  };
  const audit = { id: crypto.randomUUID(), category: "security", description: `${d.domain} is no longer verified: its TXT record is gone` };
  const ended = await sso.lapseDomain({ domain: d, at, record: (only) => eventWithAuditStatements({ event, audit }, only(EVENT_PARAMS + 1)) });
  return ended.ok && ended.value.kind === "done";
}
