# keeper-teams — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KT-A — teamspaces on the baseline's projects (RESOLVED)

keeper-core §6 said teamspaces map to projects, and the code supports it:
project-scoped role assignments, the policy engine's project roles, and
project-scoped API keys exist. Cost: a project carries environments and
config the teamspace never uses, and the free plan capped projects at 3 (KT-1
raises it and backfills the materialized rows). A Keeper-only table would
have meant a second membership model. Kept.

## KT-B — SAML in a Worker (RISK, resolved in KT-6)

SAML needs XML canonicalisation and signature verification. The maintained
libraries (`@node-saml/node-saml`, `xml-crypto`, `@xmldom/xmldom`) target
Node; under `nodejs_compat` they may or may not run, and their bundle adds to
identity-worker. KT-6 spikes first. If it fails, OIDC ships alone (every major
IdP speaks it) and SAML becomes a follow-up with a broker as the owner's
option. Writing a verifier ourselves is ruled out.

**Resolved:** the spike passed. `@node-saml/node-saml` 5.2.0 runs under
`nodejs_compat` with `xml-encryption` (encrypted assertions, which Keeper
refuses) replaced by a stub, because it needs `node:fs`. identity-worker grew
from 165 KiB (33 KiB gzipped) to 1,415 KiB (248 KiB gzipped). In workerd,
Keeper's own `saml.ts` accepted a good answer and refused 16 bad ones.

## KT-C — one access function, one more input (RISK, mitigated)

Teamspaces change the base of KS's effective-access function, the place
where Notion clones leak (KP-L). Mitigation: no second function; the
teamspace facts are an input; KT-2's tests repeat KS's three leak checks
(tree, search, MCP) for each access mode, plus backlinks; independent review.

## KT-D — owners and private teamspaces (SETTLED)

Owners can manage a private teamspace's settings and members but not read its
pages unless they join, which is audited. Notion's model. A stricter model
(owners cannot even list members) would lock companies out of their own data;
a looser one (owners read everything) makes "private" meaningless. Revisit if
a customer asks for an enterprise "admin content access" switch.

## KT-E — groups outside `membership_role_assignments` (RESOLVED)

That table's `subject_type` CHECK allows only `user` and `service_principal`,
and SQLite cannot alter a CHECK. A separate `membership_group_project_roles`
table, expanded in the authorization context, avoids a risky table rebuild of
the baseline's most sensitive table.

## KT-F — SSO enforcement is at sign-in, by domain (ACCEPTED)

Turning on Require SSO does not end sessions that signed in with an email
code; an admin can sign people out from the member list. Per-session,
per-org enforcement would need the session to record how it signed in and
every authorization to check it. Revisit if a customer's compliance requires
it.

## KT-G — domain verification over DNS-over-HTTPS (RISK, mitigated)

The worker resolves the TXT record through a fixed DoH host, so it makes no
request to an admin-supplied host for verification. A record not yet
propagated fails with a plain message and can be retried. Public mail domains
are refused so nobody can claim `gmail.com`.

## KT-H — plans and billing (OPEN: the owner decides)

Billing is off. If the owner turns it on, design §7 is the mapping and the
entitlement keys are ready to check; the price points, the provider account
(Polar is wired in the baseline) and whether SSO is a paid feature are the
owner's decisions. Nothing in this epic waits on it.

## KT-I — an IdP account to test SSO and SCIM (RISK)

SSO and SCIM cannot be verified against a mock alone. An Okta developer org is
free; Entra ID needs a tenant. The owner creates the test IdP accounts (an
account creation is the owner's step); KT-6 and KT-7 document exactly what to
configure.
