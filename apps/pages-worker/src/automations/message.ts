// keeper-automation KU-4: the tokens of a notification's message (design §4.1).

import type { PropertyValue } from "@saas/contracts/databases";
import type { DbProperty } from "@saas/db/databases";

export interface MessageContext {
  title: string;
  url: string;
  actorName: string;
  /** Text of the property that set it off, before and after. */
  old: string;
  now: string;
  properties: readonly DbProperty[];
  values: ReadonlyMap<string, PropertyValue>;
  /** Names of the people the values hold. */
  names: ReadonlyMap<string, string>;
}

/** A property's value in words, as the app shows it. */
export function valueText(p: Pick<DbProperty, "type" | "config">, v: PropertyValue | undefined, names: ReadonlyMap<string, string>): string {
  if (p.type === "checkbox") return v === true ? "Yes" : "No";
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) {
    if (p.type === "person") return v.map((id) => names.get(id) ?? "Someone").join(", ");
    if (p.type === "files") return v.length === 1 ? "1 file" : `${v.length} files`;
    const options = new Map((p.config.options ?? []).map((o) => [o.id, o.name]));
    return v.map((id) => options.get(id) ?? id).join(", ");
  }
  if (typeof v === "object") return v.end ? `${v.start} to ${v.end}` : v.start;
  if (p.type === "select" || p.type === "status") return (p.config.options ?? []).find((o) => o.id === v)?.name ?? "";
  if (p.type === "relation") return v === 1 ? "1 row" : `${String(v)} rows`;
  return String(v);
}

/** The people a set of values names, to look up. */
export function peopleIn(properties: readonly DbProperty[], values: ReadonlyMap<string, PropertyValue>): string[] {
  return properties.flatMap((p) => {
    const v = p.type === "person" ? values.get(p.id) : null;
    return Array.isArray(v) ? v : [];
  });
}

/** One pass: what a token fills in is never read for tokens itself. */
export function fillMessage(message: string, ctx: MessageContext): string {
  return message
    .replace(/\{\{\s*(row\.title|row\.url|trigger\.old|trigger\.new|actor\.name|prop:([^}]{1,100}))\s*\}\}/g, (_all, token: string, prop: string | undefined) => {
      if (prop !== undefined) {
        const name = prop.trim().toLowerCase();
        const p = ctx.properties.find((x) => x.name.trim().toLowerCase() === name);
        return p ? valueText(p, ctx.values.get(p.id), ctx.names) : "";
      }
      if (token === "row.title") return ctx.title;
      if (token === "row.url") return ctx.url;
      if (token === "trigger.old") return ctx.old;
      if (token === "trigger.new") return ctx.now;
      return ctx.actorName;
    })
    .slice(0, 4000);
}
