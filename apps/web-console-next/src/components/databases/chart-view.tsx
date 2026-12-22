"use client";

// KA-6: the chart view. Bar, line, donut or a single number, drawn as inline
// SVG by lib/charts.ts in the accent and its tints, the axis and grid in the
// divider. The numbers come from the aggregate route, computed on the server
// over every row. Hover a bar for its value; click it for its rows.

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type {
  AggregateGroup,
  PublicDatabase,
  PublicView,
} from "@saas/contracts/databases";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useSession } from "@/lib/session";
import { pagePath } from "@/lib/routes";
import {
  barLayout,
  donutArcs,
  formatNumber,
  groupFilter,
  lineLayout,
  PAD,
  sortGroups,
  type ChartType,
} from "@/lib/charts";

const SIZE = { width: 640, height: 300 };

export interface ChartViewProps {
  orgId: string;
  slug: string;
  database: PublicDatabase;
  view: PublicView;
  onOpenRow?: ((rowId: string) => void) | undefined;
}

export function ChartView({
  orgId,
  slug,
  database,
  view,
  onOpenRow,
}: ChartViewProps) {
  const { client } = useSession();
  const type: ChartType = view.config.chartType ?? "bar";
  const groupBy =
    type === "number"
      ? null
      : (view.config.groupByPropertyId ??
        database.properties.find(
          (p) => p.type === "status" || p.type === "select",
        )?.id ??
        null);
  const aggregate = view.config.aggregate ?? { fn: "count" as const };
  const dateUnit = view.config.dateUnit ?? "month";
  const request = {
    ...(view.config.filter ? { filter: view.config.filter } : {}),
    groupByPropertyId: groupBy,
    dateUnit,
    aggregate,
  };
  const q = useQuery({
    queryKey: [
      "databases",
      orgId,
      database.id,
      "rows",
      view.id,
      "chart",
      JSON.stringify(request),
    ],
    queryFn: () => client.databases.aggregate(orgId, database.id, request),
    staleTime: 10_000,
  });
  const [picked, setPicked] = React.useState<AggregateGroup | null>(null);
  const groupProp = database.properties.find((p) => p.id === groupBy) ?? null;
  const valueName =
    aggregate.fn === "count"
      ? "Count"
      : `${aggregate.fn[0]!.toUpperCase()}${aggregate.fn.slice(1)} of ${database.properties.find((p) => p.id === aggregate.propertyId)?.name ?? "?"}`;

  if (q.isError)
    return (
      <p className="border-t border-border py-6 text-sm text-faint">
        Couldn&apos;t draw this chart.
      </p>
    );
  if (!q.data)
    return (
      <p className="border-t border-border py-6 text-sm text-faint">Loading…</p>
    );
  const groups =
    type === "line"
      ? sortGroups(q.data.groups, "label")
      : sortGroups(
          q.data.groups,
          view.config.sortGroups ??
            (groupProp?.type === "date" ? "label" : "value"),
        );
  const named = groups.map((g) => ({ ...g, label: g.label || "No value" }));

  return (
    <div className="border-t border-border pt-3">
      {type === "number" ? (
        <div className="py-8 text-center">
          <p className="text-5xl font-semibold tabular-nums text-primary">
            {formatNumber(q.data.total)}
          </p>
          <p className="mt-2 text-sm text-faint">
            {valueName} · {q.data.rowCount} rows
          </p>
        </div>
      ) : named.length === 0 ? (
        <p className="py-6 text-sm text-faint">No rows</p>
      ) : (
        <figure>
          <svg
            viewBox={`0 0 ${SIZE.width} ${SIZE.height}`}
            role="img"
            aria-label={`${valueName} by ${groupProp?.name ?? "row"}`}
            className="h-auto w-full"
          >
            {type === "bar" ? (
              <Bars
                groups={named}
                horizontal={view.config.orientation === "horizontal"}
                onPick={setPicked}
              />
            ) : null}
            {type === "line" ? (
              <Line groups={named} onPick={setPicked} />
            ) : null}
            {type === "donut" ? (
              <Donut groups={named} onPick={setPicked} />
            ) : null}
          </svg>
          <figcaption className="mt-1 text-xs text-faint">
            {valueName}
            {groupProp ? ` by ${groupProp.name}` : ""} · {q.data.rowCount} rows
            {q.data.truncated ? " · the first 50 groups" : ""}
          </figcaption>
        </figure>
      )}
      <GroupRows
        orgId={orgId}
        slug={slug}
        database={database}
        view={view}
        groupBy={groupBy}
        dateUnit={dateUnit}
        group={picked}
        onClose={() => setPicked(null)}
        onOpenRow={onOpenRow}
      />
    </div>
  );
}

function Axis({ ticks, max }: { ticks: number[]; max: number }) {
  const plotH = SIZE.height - PAD.top - PAD.bottom;
  return (
    <g className="text-faint">
      {ticks.map((t) => {
        const y = PAD.top + plotH - (t / max) * plotH;
        return (
          <g key={t}>
            <line
              x1={PAD.left}
              x2={SIZE.width - PAD.right}
              y1={y}
              y2={y}
              className="stroke-border"
              strokeWidth={1}
            />
            <text
              x={PAD.left - 6}
              y={y + 4}
              textAnchor="end"
              className="fill-current text-[11px]"
            >
              {formatNumber(t)}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function short(label: string): string {
  return label.length > 14 ? `${label.slice(0, 13)}…` : label;
}

function Bars({
  groups,
  horizontal,
  onPick,
}: {
  groups: AggregateGroup[];
  horizontal: boolean;
  onPick: (g: AggregateGroup) => void;
}) {
  const { bars, scale } = barLayout(
    groups,
    SIZE,
    horizontal ? "horizontal" : "vertical",
  );
  return (
    <>
      {horizontal ? null : <Axis ticks={scale.ticks} max={scale.max} />}
      {bars.map((b, i) => (
        <g
          key={`${b.key}-${i}`}
          role="button"
          tabIndex={0}
          onClick={() => onPick(groups[i]!)}
          onKeyDown={(e) => e.key === "Enter" && onPick(groups[i]!)}
          className="cursor-pointer outline-none"
        >
          <title>{`${b.label}: ${formatNumber(b.value)}`}</title>
          <rect
            x={b.x}
            y={b.y}
            width={Math.max(b.w, 1)}
            height={Math.max(b.h, 1)}
            rx={3}
            className="fill-primary opacity-85 hover:opacity-100"
          />
          {horizontal ? (
            <text
              x={b.x + 4}
              y={b.y + b.h / 2 + 4}
              className="fill-primary-foreground text-[11px]"
            >
              {short(b.label)}
            </text>
          ) : (
            <text
              x={b.x + b.w / 2}
              y={SIZE.height - PAD.bottom + 16}
              textAnchor="middle"
              className="fill-muted-foreground text-[11px]"
            >
              {short(b.label)}
            </text>
          )}
        </g>
      ))}
    </>
  );
}

function Line({
  groups,
  onPick,
}: {
  groups: AggregateGroup[];
  onPick: (g: AggregateGroup) => void;
}) {
  const { points, path, scale } = lineLayout(groups, SIZE);
  const every = Math.max(1, Math.ceil(points.length / 8));
  return (
    <>
      <Axis ticks={scale.ticks} max={scale.max} />
      <path d={path} fill="none" strokeWidth={2} className="stroke-primary" />
      {points.map((p, i) => (
        <g
          key={`${p.key}-${i}`}
          role="button"
          tabIndex={0}
          onClick={() => onPick(groups[i]!)}
          className="cursor-pointer outline-none"
        >
          <title>{`${p.label}: ${formatNumber(p.value)}`}</title>
          <circle cx={p.x} cy={p.y} r={4} className="fill-primary" />
          {i % every === 0 ? (
            <text
              x={p.x}
              y={SIZE.height - PAD.bottom + 16}
              textAnchor="middle"
              className="fill-muted-foreground text-[11px]"
            >
              {short(p.label)}
            </text>
          ) : null}
        </g>
      ))}
    </>
  );
}

function Donut({
  groups,
  onPick,
}: {
  groups: AggregateGroup[];
  onPick: (g: AggregateGroup) => void;
}) {
  const cx = 150;
  const cy = SIZE.height / 2;
  const arcs = donutArcs(groups, cx, cy, 120, 72);
  return (
    <>
      {arcs.map((a, i) => (
        <g
          key={`${a.key}-${i}`}
          role="button"
          tabIndex={0}
          onClick={() =>
            a.key !== "__other" &&
            onPick(
              groups.find((g) => g.key === a.key && g.label === a.label) ??
                groups[0]!,
            )
          }
          className="cursor-pointer outline-none"
        >
          <title>{`${a.label}: ${formatNumber(a.value)} (${Math.round(a.fraction * 100)}%)`}</title>
          {/* Tints of the accent: each slice a step lighter. */}
          <path
            d={a.path}
            className="fill-primary stroke-background"
            strokeWidth={2}
            fillRule="evenodd"
            style={{ opacity: Math.max(0.25, 1 - i * 0.11) }}
          />
        </g>
      ))}
      {arcs.map((a, i) => (
        <g key={`l-${a.key}-${i}`}>
          <rect
            x={320}
            y={40 + i * 26}
            width={12}
            height={12}
            rx={2}
            className="fill-primary"
            style={{ opacity: Math.max(0.25, 1 - i * 0.11) }}
          />
          <text x={340} y={50 + i * 26} className="fill-foreground text-[12px]">
            {`${short(a.label)} · ${formatNumber(a.value)}`}
          </text>
        </g>
      ))}
    </>
  );
}

/** The rows behind a clicked group, in a dialog. */
function GroupRows({
  orgId,
  slug,
  database,
  view,
  groupBy,
  dateUnit,
  group,
  onClose,
  onOpenRow,
}: {
  orgId: string;
  slug: string;
  database: PublicDatabase;
  view: PublicView;
  groupBy: string | null;
  dateUnit: "day" | "week" | "month" | "year";
  group: AggregateGroup | null;
  onClose: () => void;
  onOpenRow?: ((rowId: string) => void) | undefined;
}) {
  const { client } = useSession();
  const property = database.properties.find((p) => p.id === groupBy) ?? null;
  const filter = group
    ? groupFilter(
        view,
        property,
        groupBy,
        group.key,
        group.label === "No value" ? "" : group.label,
        dateUnit,
      )
    : null;
  const q = useQuery({
    queryKey: [
      "databases",
      orgId,
      database.id,
      "rows",
      view.id,
      "chart-rows",
      JSON.stringify(filter),
    ],
    enabled: group !== null && filter !== null,
    queryFn: () =>
      client.databases.query(orgId, database.id, {
        filter: filter!,
        limit: 50,
        count: true,
      }),
  });
  return (
    <Dialog
      open={group !== null}
      onOpenChange={(open) => (open ? null : onClose())}
    >
      <DialogContent className="max-w-[480px]">
        <DialogTitle>{group?.label || "No value"}</DialogTitle>
        {filter === null ? (
          <p className="text-sm text-faint">
            These rows link to pages you cannot open.
          </p>
        ) : null}
        <ul className="max-h-[50vh] overflow-y-auto">
          {(q.data?.rows ?? []).map((r) => (
            <li key={r.id}>
              {onOpenRow ? (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenRow(r.id);
                  }}
                  className="flex h-8 w-full items-center rounded-sm px-2 text-left text-sm hover:bg-hover"
                >
                  <span className="truncate">{r.title || "Untitled"}</span>
                </button>
              ) : (
                <Link
                  href={pagePath(slug, r.id)}
                  className="flex h-8 items-center rounded-sm px-2 text-sm hover:bg-hover"
                >
                  <span className="truncate">{r.title || "Untitled"}</span>
                </Link>
              )}
            </li>
          ))}
        </ul>
        {q.data?.total !== undefined &&
        q.data.total > (q.data.rows.length ?? 0) ? (
          <p className="text-xs text-faint">
            {q.data.total} rows; the first 50 shown
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
