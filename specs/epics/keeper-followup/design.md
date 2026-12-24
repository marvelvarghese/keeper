# keeper-followup — design

## 0. What exists

- KU: the event catalogue (`docs/api/events.md`), webhooks that deliver, and
  automations. meetings-worker emits nothing.
- integrations-worker: OAuth with PKCE, encrypted refresh tokens and a
  `CalendarProvider` for Google and Microsoft, read-only.
- KS: a page shared with an email address as a guest.

## 1. Events

| Event | When | Data |
|---|---|---|
| `meeting.created` | the meeting page exists | page id |
| `meeting.recording_stopped` | the last chunk is in | duration |
| `meeting.notes_ready` | a run of Enhance has written its notes | page id, run id |
| `meeting.shared` | shared with attendees | count |

Each uses the page's id and KU-3's rule: a restricted page's event carries no
title. No event has transcript text or an attendee's address; a consumer
fetches the page with its own key. They are written in the same batch as the
change they report. Automations gain the trigger *notes are ready*, on a
teamspace or a series.

## 2. The draft

`kx_drafts (id, org_id, user_id, page_id, to JSON, subject, body, state,
expires_at)`, private to its member. It is not on the page, because the page
may be shared before the draft is ready to be seen.

The model writes from the page's notes, never the transcript, so a draft holds
nothing that a reader of the page could not see. *Copy* and *Open in mail app*
(`mailto:`, cut to a safe length with a link to the notes) need no connection.

## 3. Sending

A second, separate consent on the connections KG-15 made:

| Provider | Scope | Google's or Microsoft's class |
|---|---|---|
| Gmail | `gmail.send` | sensitive: app verification, no security assessment |
| Microsoft 365 | `Mail.Send` | delegated, consented by the user where the tenant allows |

Reading mail or creating Gmail drafts (`gmail.readonly`, `gmail.compose`) is
restricted and brings a security assessment when the data reaches a server, so
the draft lives in Keeper.

*Send* moves the draft from `draft` to `sending` with a conditional update; the
second press finds it moved. A provider timeout leaves `unknown`, and the app
says to check Sent before trying again. It is never retried by itself.

## 4. Sharing with attendees

The ordinary Share path, with each ticked address a guest at view. The
transcript is its own choice, off by default, stored as
`kg_meetings.transcript_for_guests`. Today a guest cannot open a transcript at
all (`meeting.read` needs a workspace role), while every member who can open
the page can. KX-4 adds a guest's read for this one case and changes nothing
for members.

## 5. Series

`kg_series (org_id, user_id, series_key, parent_page_id, template_id,
destination_id)`, keyed by the calendar's recurring event id. It replaces the
per-event template choice for instances of the series that have none.

## 6. Slack, Zapier, HubSpot

- Slack is a KU-6 destination and an action. If the owner later registers a
  Slack app (KU-E), these keep working.
- Zapier is a client of the public API, and needs no code of ours at run time.
  Its triggers ask the API every few minutes instead of being told by a
  webhook: managing endpoints takes an admin's key, and a key that can change
  members should not be given to another service. Webhooks with a right of their
  own may come later, as a change with its own review.
- HubSpot is a `CrmProvider` in integrations-worker: `find(email, domain)`,
  `upsertNote`. `kx_crm_links (page_id, provider, record_id, content_hash)`
  makes an edit update the same record. If the record's text no longer hashes
  to what Keeper sent, a person edited it, and Keeper stops and says so.

## 7. Out of scope

Automatic sending, sequences, reading replies, tracking opens, writing to
calendars, exporting to Notion (Keeper already exports Markdown).
