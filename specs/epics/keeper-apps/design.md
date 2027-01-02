# keeper-apps (KQ) — Design

What the owner asked for (January 2, 2027): a page can be an app that AI makes
from Keeper's own blocks; its data stays in Keeper's databases; templates are
for the AI, never a list for people; a plain page does not fill up with blocks;
two apps to begin with, CRM and Diary, turned on in Settings; the website first.

## 1. The piece

One new block type, `piece`, with two props: `kind`, and `spec`, its settings as
JSON text of at most 4 KB. A page that works like an app is an ordinary page
with pieces among its text, so comments, history, sharing, live editing and
search need nothing new.

- `kind` has no list of allowed values in the schema. The list is in
  `packages/contracts/src/pieces.ts`, so a new kind changes no schema shape and
  needs no bump, and an app that does not know a kind keeps the block.
- `parsePiece` is the one validator: known kinds, looks and sizes, no unknown
  setting, properties and options by id, no link, markup or hidden character
  anywhere. The app runs it before it draws one, pages-worker before it stores
  one an agent wrote, and Markdown before it reads one back.
- `checkPiece` holds a piece against its database: each property is there and of
  a type that fits. Its answers are sentences, for a person or for the AI.
- Everything a piece reads or writes is the viewer's own request. A piece gives
  nobody a figure from a database they cannot open.

| Kind | What it is |
|---|---|
| header | the page's face: a picture, a colour, an icon or words; its title is the page's own |
| switch | turns every piece over one database to one option; each person's own, never saved |
| number | one live figure, alone, divided by another, or against the period before |
| goal | how far along: a gauge, a ring, a bar |
| add | one to four fields and a button |
| cards | rows with a face of their own |
| one | the row that matters now, with one button |
| days | a week ahead, or five weeks back |
| chart | bars, a line, sideways bars, a ring |
| board | columns by a choice |
| deals | CRM: stages with their totals |
| leaf, month | Diary: a day's page to turn, and the month |

**Widths.** A piece has a size (a third, half, two thirds, full) and pieces that
follow each other share a row. That is a grid in the page's own list of blocks,
not a `columnList`: nothing is nested, so moving one is moving one block, and a
phone app reads the size from the settings. The first notes had columns here.

**Charts and boards** are kinds too. They read the query and aggregate routes
like the others, rather than each making a saved view on the database.

## 2. Apps

CRM and Diary are records in code: an id, a name, the kinds they bring and the
page they make. A workspace turns them on in Settings. Turned off, their data
stays and their pieces show it as a plain list.

## 3. AI

The model never writes an id or a setting nobody checked: it names databases and
properties, the server turns names into ids, and `parsePiece` and `checkPiece`
judge the result, whose sentences go back to the model. The person sees the page
before it is made.

## Not done here

Other people's apps and a marketplace; anything that runs code in a page; the
phone apps, until the owner has agreed the design on the website.
