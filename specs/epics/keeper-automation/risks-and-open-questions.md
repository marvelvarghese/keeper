# keeper-automation — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KU-A — the API is the edge as it stands (RESOLVED)

Publishing `/v1` as the API means internal changes become breaking changes
for scripts. Mitigation: only the routes in `openapi.yaml` carry a promise
("additive changes only within /v1"), the coverage test forces a decision for
every new route, and the document and room routes stay undocumented. A
separate public API layer was rejected as a second path to keep in step.

## KU-B — automations as their author (RESOLVED)

An automation acts with its author's current access, re-checked at run
time. Rejected: a workspace-level automation identity (it would let a member
build an automation that writes where they cannot), and the triggering
person's identity (an automation would change behaviour depending on who
edited the row). Cost: when the author leaves, their automations stop and say
why; an admin can take one over by editing it, which makes them the author.

## KU-C — automation storms (RISK, mitigated)

A bulk edit of 1,000 rows can queue 1,000 runs. Limits: automations never
trigger automations; the scheduler runs 25 per alarm and re-arms at once while
work remains; Slack is paced at one message a second per destination; a
database may have at most 20 enabled automations; runs older than 30 days are
deleted. A workspace whose queue stays above 5,000 runs is logged.

## KU-D — outbound calls from a Worker (RISK, mitigated)

Slack and GitHub calls go only to fixed hosts (`hooks.slack.com`,
`api.github.com`); webhook endpoints are the baseline's, which already accepts
https URLs only. No member-supplied URL is fetched by pages-worker. Slack URLs
and any token are encrypted at rest with `KEEPER_SECRET_KEY` and never
returned by a route.

## KU-E — a Slack app (OPEN: the owner decides)

Incoming webhooks need no Slack app but post only to the channel chosen when
the URL was made, and cannot unfurl Keeper links. A registered Slack app
("Add to Slack" OAuth, unfurls, channel choice per automation) needs the
owner to create the app and hold its client secret. Decide after KU-6 is in
use.

## KU-F — a GitHub App for Keeper (OPEN: the owner decides)

The integrations worker expects a GitHub App per environment (app id,
private key, webhook secret as runtime secrets). Registering one is the
owner's step; KU-7 starts only after it exists.

## KU-G — publishing the extension (OPEN: the owner decides)

The Chrome Web Store needs a developer account with a one-time fee and a
review; Firefox Add-ons needs an account and a review. Both put the product
name in public, which also touches KP-Q (the Keeper trademark flag). The code
ships in the repository and loads unpacked until the owner publishes.

## KU-H — delegated sessions (RISK, mitigated)

A new way to mint a session is a sign-in change. Limits: only a signed-in
person can mint one, from the app's own origin, with a nonce the extension
chose; the session is labelled, listed, revocable, ends in 90 days and with
"Sign out everywhere"; the content script that receives it runs only on the
app's `/clipper/connect` path. Independent review on KU-8.

## KU-I — event payloads and private text (RESOLVED)

Webhooks deliver the event log outward. `database.row.updated` carries old and
new values only for select, status, checkbox, date and person properties, and
never text, so a webhook subscriber does not receive page or cell text it
could not otherwise read. A page's title is in page events already (the
baseline's `appendPageEvent` puts it in the payload); that stays.
