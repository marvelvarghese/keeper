# zapier: architecture

`client.ts` sends requests through a `Send` that is passed in, so tests give it
the real server and Zapier's own client fits it. Every failure is a
`KeeperProblem` of one of four kinds: sign in again, slow down, refused,
unavailable. Its message is for the person who runs the Zap, and never holds
the key.

## Triggers ask, they are not told

Zapier asks every 1 to 15 minutes, by the person's plan, and starts a Zap once
for each `id` it has not seen. Webhooks would be at once, but managing them
takes an admin's key, and a key that can change members should not be given to
another service. A narrower right for webhooks can come later as its own
change; what a Zap sees would stay the same.

- **New row** reads the database newest first (`created_time`), 100 at a time,
  and answers with rows at most 3 days old, 10 pages at the most: more than
  1,000 new rows between two polls are not all told of.
- **Nothing older is ever in a poll.** An old row comes up the list when a newer
  one is deleted, and Zapier has not seen its `id`. Whoever sets a Zap up needs
  examples of any age: that is `examples`, which must never be on for a poll.
- **Rows made in the same instant** each have their own `id`, so each is told
  of. One that moves between two pages while they are read comes once.
- **A row taken out of the trash** keeps its `id` and its time, so it is not
  new again.
- **A row made in the minute before a Zap was turned on** starts it, since the
  first poll did not have it yet.
- **A row is told of from its second minute on**: one made in the app starts
  empty, and somebody is writing its name.
- **Notes ready** reads the meetings made in the last 30 days, 500 at the most, and
  its `id` is the meeting's: notes written again start no second Zap. The notes
  are asked for when a Zap runs, not at every poll. The transcript is never
  read.

## Columns

A field's key is the property's id and its label the column's name, so renaming
a column breaks no Zap. Options are taken by name too, whatever the case. A
value that does not fit, and a field whose column is gone, are refused with the
reason, never dropped. People, files and relations are left out: they are ids of
things a Zap cannot open.

## Sending an action again

A page is sent with an id of its own and a row with an `Idempotency-Key`, so
sending again after no answer makes no second page, and hardly ever a second
row: only when the row was saved and the edge failed before it could keep the
answer. A clash (409 without a reason: two rows added at the same moment, or a
page whose text could not be written) is sent again with a new key or id, since
the old one keeps its answer.

## What it stands on

`GET /v1/auth/resolve`, pages, databases, rows and content are in the public
API's document. The lists of meetings and of teamspaces are not yet: they would
have to be added to `docs/api/openapi.yaml` before the app is published, since
only what is there is promised not to change.
