# keeper-phones — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KZ-A — native apps, against an earlier decision (RESOLVED)

keeper-meetings design §8 chose Tauri around the website for the phones and
rejected a native rebuild, because it means writing the editor and every screen
a second time. On 2026-12-31 the owner chose native apps for iPhone and Android
that look and move like the design in `design.md`. The cost §8 names is real
and is why KZ3 comes before every other native screen. The Tauri phone app
(KG-13) stays until the native ones replace it, and its recorder
(`keeper-mobile-audio`) is used again.

## KZ-B — an editor that removes what it does not know (RISK)

A page is one Yjs document that the website, the server and agents write. An
app that rebuilt it from what is on the screen would drop blocks it cannot
draw. The native apps change only what was edited, show an unknown block as a
tile with its name, and send the schema version with each save (KB-1's guard).
The parity test in KZ-5 holds them to it.

## KZ-C — a pull to the right against the browser's own (RISK, mitigated)

Safari and Chrome go back on a pull from the very edge of the screen. The app
leaves the outer 24px to the browser, except where it is installed.

## KZ-D — the one button hides three names (ACCEPTED)

One touch more than a tab bar. The owner asked for something that is hidden
most of the time (2026-12-31). A press that slides chooses in one movement, and
the shortcuts and links work as before.

## KZ-E — the editor trial fails (OPEN, the owner)

Then the page's body stays the website's editor in a web view and everything
around it is native. Decide on what KZ-5 and KZ-6 show.

## KZ-F — the name (OPEN, the owner)

The app says Memorize on every screen; the owner says Keeper. Nothing is
renamed by this epic.

## KZ-G — the stores (OPEN, the owner)

An Apple developer account and a Google Play account, signing, and deleting an
account from the app, which both stores ask for.
