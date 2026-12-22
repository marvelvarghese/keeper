import type { DbProperty } from "@saas/db/databases";
import { relationOf } from "../handlers/relations.js";
import { propertyPublicId } from "../ids.js";
import type { QueryProperty } from "./query.js";

/** A database's properties as the query compiler knows them. */
export function queryPropertiesOf(properties: readonly DbProperty[]): QueryProperty[] {
  return properties.map((p) => {
    const r = relationOf(p);
    return {
      id: p.id,
      publicId: propertyPublicId(p.id),
      type: p.type,
      ...(r ? { relation: { forwardId: r.relation.forwardId, side: r.side } } : {}),
      ...(p.type === "rollup" || p.type === "formula" ? { result: p.config.resultType ?? "text", volatile: p.config.volatile === true } : {}),
    };
  });
}
