// The text of docs/api/events.md, from the catalogue in src/keeper-events.ts.
import type * as Catalogue from "../src/keeper-events.ts";

const code = (names: readonly string[]): string => names.map((n) => `\`${n}\``).join(", ");

export function renderEventsDoc({ KEEPER_EVENTS, KEEPER_EVENT_AREAS, KEEPER_EVENT_AREA_DATA }: typeof Catalogue): string {
  const out = [
    "<!-- Generated from packages/contracts/src/keeper-events.ts by `pnpm --filter @saas/contracts events-doc`. Do not edit. -->",
    "",
    "# Events",
    "",
    "What a webhook endpoint can subscribe to: one type, every type of an area",
    "(`page.*`), or everything (`*`). A delivery's `data` holds `orgId` and the",
    "fields below; ids are the API's own.",
    "",
    "Text from a page, a comment or a transcript is never in an event, nor is an",
    "attendee's address: read the page with the API, with your own access. For",
    "a page that is restricted, or under one that is, `title`, a file's `name` and",
    "a row's `changes` are null.",
  ];
  for (const [area, label] of Object.entries(KEEPER_EVENT_AREAS) as Array<[Catalogue.KeeperEventArea, string]>) {
    out.push("", `## ${label}`, "", `Each carries ${code(KEEPER_EVENT_AREA_DATA[area])}.`, "", "| Type | When | Also carries |", "|---|---|---|");
    for (const e of KEEPER_EVENTS.filter((x) => x.type.startsWith(`${area}.`))) {
      out.push(`| \`${e.type}\` | ${e.when} | ${code(e.data)} |`);
    }
  }
  out.push(
    "",
    "`changes`, on `database.row.updated`, is `{ [propertyId]: { from, to } }` for",
    "select, status, checkbox, date and person properties. Any other property that",
    "changed is only named in `changedPropertyIds`.",
  );
  return `${out.join("\n")}\n`;
}
