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

How it works is in [architecture](architecture.md); trying it, and what is left
to publish it, in the [runbook](runbook.md).
