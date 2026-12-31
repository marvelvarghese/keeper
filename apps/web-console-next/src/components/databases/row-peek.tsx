"use client";

// KD-9: a row as a page. Its properties as label/value rows (on the row's own
// page between its title and its body, and in the peek), and the peek: the
// row from the right, over the view, with its title, its properties and its
// body in the same editor every page uses. `?peek=pg_…` keeps it open across
// a reload and in a shared link.

import * as React from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Maximize2, X } from "lucide-react";
import type { SelectOption } from "@saas/contracts/databases";
import type { PageEditorProps } from "@/components/editor/page-editor";
import { useFrame } from "@/components/app/frame-context";
import { Skeleton } from "@/components/ui/skeleton";
import { useSession } from "@/lib/session";
import { useMembers } from "@/lib/use-members";
import { pagePath } from "@/lib/routes";
import { cn } from "@/lib/cn";
import { Linked } from "@/components/knowledge/linked";
import { relatedOf } from "@/lib/database-row";
import { Cell } from "./cells";
import { CellContext, type DatabaseCellContext } from "./computed-cells";
import { TYPE_ICONS } from "./table-view";
import { useDatabase, useDatabaseActions, useRow } from "./use-database";

const PageEditor = dynamic<PageEditorProps>(() => import("@/components/editor/page-editor"), {
  ssr: false,
  loading: () => (
    <div aria-busy className="space-y-3 pt-1">
      <Skeleton className="h-4 w-[85%]" />
      <Skeleton className="h-4 w-[70%]" />
    </div>
  ),
});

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

/** The peek: the row from the right, over the view. */
export function RowPeek({
  orgId,
  slug,
  databaseId,
  rowId,
  editable,
  onClose,
}: {
  orgId: string;
  slug: string;
  databaseId: string;
  rowId: string;
  editable: boolean;
  onClose: () => void;
}) {
  const { client } = useSession();
  const { user, workspace } = useFrame();
  const pageQ = useQuery({
    queryKey: ["row-page", orgId, rowId],
    queryFn: () => client.pages.get(orgId, rowId),
    staleTime: 10_000,
  });
  const page = pageQ.data?.page;
  const actions = useDatabaseActions(orgId, databaseId);
  const [title, setTitle] = React.useState<string | null>(null);
  const shownTitle = title ?? page?.title ?? "";
  const canEdit = editable && page !== undefined && page.trashedAt === null && page.databaseId === databaseId;
  const panel = React.useRef<HTMLElement>(null);

  React.useEffect(() => {
    setTitle(null);
    panel.current?.focus();
  }, [rowId]);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && document.activeElement?.closest("[data-row-peek]")) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const saveTitle = () => {
    if (title === null || !page) return;
    const next = title.trim();
    if (next !== page.title) actions.setTitle.mutate({ rowId, title: next });
  };

  const noop = React.useCallback(() => {}, []);
  const noChild = React.useCallback(async () => null, []);

  return (
    <aside
      ref={panel}
      data-row-peek=""
      tabIndex={-1}
      aria-label={shownTitle ? `${shownTitle} (row)` : "Row"}
      className="fixed bottom-0 right-0 top-11 z-30 max-md:top-[52px] flex w-full flex-col border-l border-border bg-background shadow-float outline-none md:w-[min(50vw,760px)]"
    >
      <div className="flex h-11 shrink-0 items-center gap-1 px-3">
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
        <Link
          href={pagePath(slug, rowId)}
          aria-label="Open as a full page"
          className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <Maximize2 className="h-4 w-4" aria-hidden />
        </Link>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-10 sm:px-10">
        {pageQ.isError ? <p className="text-sm text-faint">This row isn&apos;t available.</p> : null}
        {page ? (
          <>
            <input
              aria-label="Title"
              value={shownTitle}
              readOnly={!canEdit}
              placeholder="Untitled"
              onChange={(e) => setTitle(e.target.value)}
              onBlur={saveTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
              }}
              className="mb-3 mt-2 w-full bg-transparent text-2xl font-semibold outline-none placeholder:text-faint"
            />
            <RowProperties orgId={orgId} databaseId={databaseId} rowId={rowId} title={page.title} editable={canEdit} />
            <Linked orgId={orgId} slug={slug} rowId={rowId} title={page.title} editable={canEdit} />
            <div className="border-t border-border pt-4">
              <PageEditor
                key={rowId}
                orgId={workspace.id}
                pageId={rowId}
                editable={canEdit}
                userName={user?.displayName ?? user?.email ?? ""}
                userId={user?.id}
                onStatus={noop}
                onReadOnly={noop}
                onCreateSubpage={noChild}
                onSubpageLinked={noop}
                canComment={false}
              />
            </div>
          </>
        ) : pageQ.isLoading ? (
          <Skeleton className="mt-3 h-7 w-1/2" />
        ) : null}
      </div>
    </aside>
  );
}
