# keeper-consent — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KW-A — a public route that changes state (RISK, mitigated)

The token can do one thing to one session. Rate-limited by address and token,
hashed at rest, `noindex`, no detail in errors, independent review.

## KW-B — false comfort (RISK)

A rule matches invitations, not people in the room; hiding misses things. Each
screen says what it does not do, and Keeper does not say "compliant". A member
who means to can get round a rule: by the title, or with a note that has no
event. A rule is a reminder to people who would keep it, not a lock.

## KW-C — should the notice be required by default (OPEN: the owner decides)

Offered by default, required if an admin says so. Requiring it for all is safer
and will annoy people who already say it aloud.

## KW-D — a recording made offline under a block rule (RESOLVED)

The device cannot know a new rule. The server checks on arrival, refuses and
deletes the audio, and the app says why.

## KW-E — English-first patterns (ACCEPTED)

Card, IBAN, email and phone patterns work in most languages when digits are
written; spoken digits are English only at first.
