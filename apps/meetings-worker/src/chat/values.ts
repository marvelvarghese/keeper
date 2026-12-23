import { showValue } from "@saas/contracts/database-values";
import type { PropertyValue, PublicProperty } from "@saas/contracts/databases";

/** The members a set of values names. */
export function peopleNamed(values: readonly Record<string, unknown>[]): string[] {
  const ids = values.flatMap((row) => Object.values(row).flatMap((v) => (Array.isArray(v) ? v : [])));
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && id.startsWith("usr_")))];
}

/** A row's values as the member reads them, by property id; none for an empty one. */
export function showValues(properties: readonly PublicProperty[], values: Record<string, unknown>, names: ReadonlyMap<string, string>): Record<string, string> {
  return Object.fromEntries(
    properties.flatMap((property) => {
      if (!(property.id in values)) return [];
      const value = values[property.id] as PropertyValue;
      const text = property.type === "person" && Array.isArray(value) ? value.map((id) => names.get(id) ?? "A former member").join(", ") : showValue(property, value);
      return [[property.id, text]];
    }),
  );
}
