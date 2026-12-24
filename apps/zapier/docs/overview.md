# zapier

What a Zapier app does with Keeper's public API (keeper-followup KX-7): two
triggers and two actions, as plain functions in `src/`. Nothing here is
Zapier's, and nothing is a Worker's: the app itself, on Zapier's platform, is
not made yet, and nothing here is deployed.

| | What it gives or takes |
|---|---|
| Trigger **Meeting notes ready** | title, link, date, and the page's text as Markdown; in one teamspace if chosen |
| Trigger **New row in a database** | the row's name, link and columns |
| Action **Create page** | title, Markdown text, a parent page if wanted |
| Action **Add row** | the row's name and every column a value can be written to |

Someone connects with an API key they make in Settings, API keys: Read for the
triggers, Read and write for the actions. The key finds its workspace by itself,
and reaches what it may open and nothing else.

## What to know when setting up a Zap

- **Zapier asks Keeper every 1 to 15 minutes**, by your Zapier plan. A Zap does
  not run the moment something happens.
- **New row**: a row counts from its second minute on, so that there is time to
  write its name. A Zap that was off or held up for more than 3 days misses the
  rows made before that, and one that finds more than 1,000 new rows at once
  takes the latest 1,000. A row taken back from the trash is not new.
- **Meeting notes ready**: once for each meeting, also when its notes are
  written again. Meetings made in the last 30 days count, the latest 500 of
  them. In one teamspace, a meeting filed under a page the key cannot open is
  left out.
- **Dates** in Add row are as `2026-12-24`, or a time with its offset, as
  `2026-12-24T09:00:00Z`. An option is taken by its name.
- **People, files and relations** of a database are neither given nor taken.

How it works is in [architecture](architecture.md); trying it, and what is left
to publish it, in the [runbook](runbook.md).
