# web-clipper — architecture

## Signing in

The extension has a session of its own, never an API key and never the app's own
token.

1. Connect makes a random nonce, stores it with the id of the tab it opens, and
   sends that tab to `<app>/clipper/connect?nonce=…`.
2. The app page asks whether the extension is there (`keeper-clipper-hello`).
   The connect script asks the background worker whether this tab and this nonce
   are the ones it opened, and only then answers. Without an answer the page
   makes no session.
3. The person clicks Connect. The page makes a session
   (`POST /v1/auth/sessions/delegate`) and posts its token once, to its own
   origin. If the extension doesn't say it was saved, the page ends the session.
4. The background worker takes the token from the top frame of that page, in
   that tab, with that nonce, once, within 30 minutes.

The token is in `chrome.storage.local`, closed to scripts on pages
(`setAccessLevel`) where the browser has that. The edge lets a delegated session
do three things (`isDelegatedRoute` in `@saas/contracts/auth`): list workspaces,
list and search pages, and create a page. Settings → My account → Connected apps
lists it and ends it. Connecting again ends the session there was. A 401 keeps
the token, since the edge also answers it when identity is down.

A save sends a page id of its own choosing, the same for every try of one clip,
so trying again never makes a second page.

The messages are in `@saas/contracts/clipper`, which the app shares.

## What a site can do

The capture script reads the page a person is looking at when they open the
popup, and nothing else (`activeTab`). What it reads is untrusted: scripts,
forms and frames are dropped, links keep only `http(s)` and `mailto`, and every
character that could start one of Keeper's own blocks or a formula is escaped,
in pictures' descriptions too; titles of links and pictures are left out.
`tests/web-clipper` parses the results with the parser pages-worker uses.

## The recording notice in Google Meet (KW-6)

Off until someone turns it on in the popup, which asks for Meet's pages and the
app's (`optional_host_permissions`). `src/notice.ts` then runs on the app's
pages. When a recording starts, the app posts it the notice's text and the
meeting's id; the background worker (`src/notices.ts`) finds the one Meet tab
that is in a call and runs `src/meet.ts` there, which opens the chat, writes the
text, sends it and closes the chat. It looks for buttons and the message field
only and never reads messages; `tests/web-clipper` fails if it does. A meeting's
id is noted before posting, so nothing is posted twice, also when it isn't known
whether it went. The app's side is `src/lib/meetings/meet-notice.ts`.

## Permissions

`activeTab`, `scripting`, `storage`, and the API's host. Firefox also needs the
connect page's address among its hosts, and asks for both on Connect.
