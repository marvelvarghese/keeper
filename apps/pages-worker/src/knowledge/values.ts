// keeper-knowledge KE-7: a cell as words, to be shown beside another and to be
// told apart from it.

import type { DateValue, PropertyValue } from "@saas/contracts/databases";
import type { DbProperty } from "@saas/db/databases";

export function isEmpty(value: PropertyValue | undefined): boolean {
  return value === undefined || value === null || value === "" || value === false || (Array.isArray(value) && value.length === 0);
}

/** `people`: how each person id is called. */
export function cellText(property: Pick<DbProperty, "type" | "config">, value: PropertyValue | undefined, people: ReadonlyMap<string, string> = new Map()): string | null {
  if (value === undefined || value === null || isEmpty(value)) return null;
  const option = (id: string) => property.config.options?.find((o) => o.id === id)?.name ?? "";
  if (property.type === "date") {
    const { start, end } = value as DateValue;
    return end ? `${start} – ${end}` : start;
  }
  if (property.type === "select" || property.type === "status") return option(String(value));
  if (property.type === "multi_select") return (value as string[]).map(option).filter(Boolean).join(", ");
  if (property.type === "person") return (value as string[]).map((id) => people.get(id) ?? "Someone").join(", ");
  if (property.type === "files") return `${(value as unknown[]).length} ${(value as unknown[]).length === 1 ? "file" : "files"}`;
  if (property.type === "checkbox") return "Yes";
  return String(value);
}
