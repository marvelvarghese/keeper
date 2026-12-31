# Epic: keeper-phones (KZ)

**Keeper on a phone feels made for the phone: the side menu follows your
finger, Home, Meetings and Ask are one button at the bottom, and a long page
is easy to move through. First on the website, then as two native apps.**

The website already looks right on a wide screen (KP-11 to KP-24). On a phone
it is the same screens with five tabs and a drawer that only opens and closes.

For people who read and write a lot of pages on a phone.

## Status

| Field | Value |
|-------|-------|
| Status | In progress |
| Cluster | **KZ** (KZ1–KZ4) |
| Builds on | keeper-core (KP): the app · keeper-meetings (KG): the phone layout, `keeper-mobile-audio` · keeper-offline (KN): local documents, the outbox, the schema guard · keeper-chat (KH): Ask |
| Changes | Under 768px the tab bar and the drawer go; `apps/ios` and `apps/android` come. It reverses "no native rebuild for the phones" (keeper-meetings design §8; risk KZ-A). |
| Decisions locked | (1) The website first, then the phones. (2) Two native apps: Swift with SwiftUI, Kotlin with Jetpack Compose. (3) Home, Meetings and Ask are one button at the bottom, not a bar. (4) A wide screen keeps its layout. (5) An app that does not know a block shows it and never removes it. (6) An editor trial comes before any other native screen. |
| Gate | KZ3 waits for nothing; KZ4 waits for KZ3's answer. Store releases and signing are the owner's. |
| Shipped as | |

## Read order

1. `design.md`: the website's phone layout, then the native apps
2. `implementation-plan.md`: the milestones and what "done" means for each
3. `risks-and-open-questions.md`: what could go wrong and what was decided
4. `IMPLEMENTATION-STATUS.md`: what actually shipped (kept distinct from intent)

## Milestones at a glance

| Milestone | What it lands | Done when |
|---|---|---|
| KZ1 — the phone's frame on the web | The side menu that follows the finger, the one button, the box to write or ask in | the tab bar is gone and every place is reached with a thumb |
| KZ2 — reading and lists on the web | Headings at the edge of a long page, swipes on rows | a page of 30 headings is crossed in one movement |
| KZ3 — the editor trial | One screen on each phone that opens and saves a real page | every fixture comes back with the same content |
| KZ4 — the native apps | The rest of `design.md`, in the order it gives | both apps do what the website does on a phone |
