# keeper-chat — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KH-A — reversing "built-in AI: not planned" (RESOLVED)

keeper-core left writing and answering to the member's own agent over MCP. Most
members will not set one up, and the model client is already here for Enhance.
MCP stays a first-class door; this is a second one, with the same access.

## KH-B — the 32-invocation limit (RISK)

If an alarm does not start a fresh count, multi-step answers need the batch
route in design §1. KH-1 settles it before KH-2 is built.

## KH-C — prompt injection (RISK, mitigated)

See design §6. Tests put instructions in a page, a row, a transcript and a
slide, and assert no proposal is applied and no outside address appears in an
answer.

## KH-D — confident wrong answers (RISK)

Citations are made by the server from what was read. "Not found" is an allowed
answer and scored in KH-7.

## KH-E — cost of long conversations (RISK)

12 steps, bounded results, prompt caching for the fixed part, the workspace
cap. The cap and any price are the owner's (KT-H).

## KH-F — answers outlive access (ACCEPTED)

A member's history keeps what they could read then. Deleting a member deletes
their conversations.

## KH-G — living in a worker named for meetings (ACCEPTED)

The name misleads slightly; a second worker would cost more than it explains.
