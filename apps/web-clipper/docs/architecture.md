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

Off until someone turns it on in the popup. It and the names below need the same
access from the browser (`optional_host_permissions`), so having it does not say
which was wanted: `src/meet-access.ts` keeps a choice for each, written before
the browser asks, and gives the access back when neither is on.
`src/notice.ts` then runs on the app's pages. When a recording starts, the app posts it the notice's text and the
meeting's id; the background worker (`src/notices.ts`) finds the one Meet tab
that is in a call and runs `src/post-notice.ts` there, which opens the chat, writes the
text, sends it and closes the chat. It looks for buttons and the message field
only and never reads messages; `tests/web-clipper` fails if it does. A meeting's
id is noted before posting, so nothing is posted twice, also when it isn't known
whether it went; then the card keeps saying so. What the person types meanwhile
is neither sent nor lost. The app hands over only the notice of a recording that
hears a call. The app's side is `src/lib/meetings/meet-notice.ts`.

## Names from Google Meet

```
app page ── asks, once a second, only while it records a call
  └ names-bridge.ts ── background ── meet.ts, in the one tab with a call
```

The scripts are registered only once the member has turned names on, which
asks the browser for `meet.google.com` and the app's pages. `meet.ts` watches the page only while it is
asked, and stops five seconds after the last time. Display names and times
leave the page, to the app's own page, and nothing else is read: no captions,
chat, addresses or pictures. No token is involved: the app sends the names
itself, beside its audio (`x-meeting-names`).

Every Meet tab is first asked only whether it shows a call. With two of them
none is read: which one is recorded can't be told. The server also drops names
that don't fit when the recording heard the call. Two people who show the same
name are one speaker, and someone who calls themselves Me or Them stays Them.

It is in the Chrome build only: Firefox can't record a tab's sound, so there is
no call to name.

Meet has no way to ask who speaks, so `meet-page.ts` reads what it shows, and
is the only file to change when Meet does. It has been tried against a page
made to its description, not yet in a real call.

## Permissions

`activeTab`, `scripting`, `storage`, and the API's host; for names and
the notice, Meet's and the app's, asked for when either is turned on. Firefox also needs the
connect page's address among its hosts, and asks for both on Connect.
