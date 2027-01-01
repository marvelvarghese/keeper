"use client";

// KD-9: a row's properties as label/value rows, on its own page between its
// title and its body. The page opens in the second card (keeper-desktop KL-2).

import * as React from "react";
import type { SelectOption } from "@saas/contracts/databases";
import { useMembers } from "@/lib/use-members";
import { cn } from "@/lib/cn";
import { relatedOf } from "@/lib/database-row";
import { Cell } from "./cells";
import { CellContext, type DatabaseCellContext } from "./computed-cells";
import { TYPE_ICONS } from "./table-view";
import { useDatabase, useDatabaseActions, useRow } from "./use-database";

function useMemberList(orgId: string) {
  const membersQ = useMembers(orgId);
  return React.useMemo(() => {
    const members = (membersQ.data ?? [])
      .filter((m) => m.subjectType === "user")
      .map((m) => ({ id: m.subjectId, name: m.displayName || m.email || "Someone" }));
    return { members, people: new Map(members.map((m) => [m.id, m.name])) };
  }, [membersQ.data]);
}

/** A row's properties as label/value rows, each editing in place. */
export function RowProperties({
  orgId,
  databaseId,
  rowId,
  title,
  editable,
  className,
}: {
  orgId: string;
  databaseId: string;
  rowId: string;
  title: string;
  editable: boolean;
  className?: string;
}) {
  const db = useDatabase(orgId, databaseId);
  const rowQ = useRow(orgId, databaseId, rowId, title);
  const actions = useDatabaseActions(orgId, databaseId);
  const { members, people } = useMemberList(orgId);
  const row = rowQ.data?.pages[0]?.rows[0];
  const database = db.data;
  // Its cells name what they link to, and change it, as those of a view do.
  const cellContext = React.useMemo<DatabaseCellContext>(
    () => ({ database: database ?? null, related: relatedOf(rowQ.data), rows: new Map(row ? [[row.id, row]] : []), actions, people }),
    [database, rowQ.data, row, actions, people],
  );
  if (!database) return null;
  const onCreateOption = (propertyId: string) => async (draft: Omit<SelectOption, "id">) => {
    const property = database.properties.find((p) => p.id === propertyId);
    if (!property) return null;
    const before = new Set((property.config.options ?? []).map((o) => o.id));
    const options = [...(property.config.options ?? []), draft as SelectOption];
    const res = await actions.updateProperty.mutateAsync({ propertyId, config: { ...property.config, options } }).catch(() => null);
    return res?.property.config.options?.find((o) => !before.has(o.id)) ?? null;
  };
  return (
    <CellContext.Provider value={cellContext}>
      <dl className={cn("mb-4 flex flex-col text-sm", className)} aria-label="Properties">
        {database.properties.map((p) => {
          const Icon = TYPE_ICONS[p.type];
          return (
            <div key={p.id} className="flex min-h-[33px] items-center gap-2">
              <dt className="flex w-36 shrink-0 items-center gap-1.5 truncate text-muted-foreground max-sm:w-28">
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="truncate">{p.name}</span>
              </dt>
              <dd className="min-w-0 flex-1 rounded-sm">
                <Cell
                  property={p}
                  value={row?.values[p.id]}
                  rowId={rowId}
                  orgId={orgId}
                  editable={editable && row !== undefined}
                  people={people}
                  members={members}
                  onChange={(value) => actions.setValue.mutate({ rowId, propertyId: p.id, value })}
                  onCreateOption={onCreateOption(p.id)}
                  row={row}
                  github={row?.github?.[p.id]}
                />
              </dd>
            </div>
          );
        })}
      </dl>
    </CellContext.Provider>
  );
}
