# keeper-offline — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KN-A — two seeds of one page (RESOLVED)

A page created offline and also seeded by the server would get two root
paragraphs, because each seed is a different Yjs insert. The deterministic
seed (fixed client id 0, block id from the page id) makes both the same
insert, which Yjs merges as one. Pages made before KN-1 keep random seeds and
cannot be created offline anyway, since they already exist.

## KN-B — a cached App Router page served for another URL (RISK)

The service worker's navigation fallback assumes the client-rendered app can
boot from a cached HTML document of a different URL. Next's App Router embeds
the route's params in the payload; it may render the wrong page or fail to
hydrate. KN-2 starts with a spike. If it fails, offline navigation is per URL
(each offline-set page's HTML is cached when its document is) and opening a
page never visited on the device says so.

## KN-C — y-prosemirror deletes nodes an old schema does not know (RESOLVED by KB-1)

A service-worker-cached app can be weeks old. keeper-blocks' schema-version
guard makes it read-only on pages written by a newer schema, and the update
prompt (KN-5) moves people forward. KN depends on KB-1 for this reason.

## KN-D — last writer wins on metadata and cells (ACCEPTED)

Titles, icons, positions and database cell values are not CRDTs here; two
offline edits of the same field end with the later replay. Page content, the
thing people write offline, merges properly. Notion behaves the same on
properties. Revisit only if people lose renames in practice.

## KN-E — local data unencrypted (ACCEPTED)

IndexedDB is protected by the operating system account and the browser
profile, as Notion's and AFFiNE's desktop apps are. Encryption at rest would
need a key the device can open without the network, which the OS account
already is. Mitigation: wipe on sign-out; the offline set is bounded.

## KN-F — phone apps in the stores (OPEN: the owner decides)

The PWA covers phones without store review. App Store and Play presence,
and push notifications on iOS without an installed PWA, need Capacitor
wrappers around the hosted app, an Apple developer account (99 USD a year)
and a Play account (25 USD once), plus review cycles. The owner decides
whether and when; nothing in this epic blocks it.

## KN-G — signing and notarising desktop builds (OPEN: the owner decides)

macOS refuses unsigned apps by default and Windows SmartScreen warns. Signing
needs an Apple developer membership and a Windows code-signing certificate
(roughly 100 to 400 USD a year). KN-6 ships unsigned builds for testing;
KN-7 waits for the owner to buy and provide the certificates. Costs money,
so it is the owner's call (STATE §8).

## KN-H — Tauri over Electron (RESOLVED)

Tauri 2 uses the system WebView: a download of a few MB, no Chromium to keep
patched, and Keeper needs no Node APIs in the window. Costs: three WebViews
to test (WebKit on macOS, WebView2 on Windows, WebKitGTK on Linux), and
WebKitGTK lags. The window loads the hosted app, so it is the same app the
browser runs. Electron was rejected for size and the patching burden;
AFFiNE ships Electron and pays both.

## KN-I — storage pressure and eviction (RISK, mitigated)

Browsers may evict IndexedDB under storage pressure, and iOS evicts
non-installed sites after seven days unused. The app asks
`navigator.storage.persist()` after the first offline-set sync, caps the set
at 50 MB, and never treats a missing local copy as an error: the page loads
from the server when online. Unsent changes are the one thing eviction could
lose; the indicator shows them and the outbox sends as soon as there is a
network.

## KN-J — outbox ordering across tabs (RISK, mitigated)

Two tabs offline both enqueue. The outbox is one IndexedDB store with an
auto-increment `seq` and a Web Lock (`navigator.locks.request("keeper-outbox")`)
held by the one tab that sends, so ops leave in one order from one sender.
