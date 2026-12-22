"use client";

import * as React from "react";
import Link from "next/link";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { AUDIT_KINDS, type AuditKind } from "@saas/contracts/events";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import {
  AUDIT_EXPORT_MAX,
  AUDIT_KIND_LABELS,
  NO_AUDIT_FILTERS,
  actorLabel,
  actorNames,
  addSeen,
  auditCsv,
  auditQuery,
  auditText,
  collectAudit,
  hasFilters,
  type ActorNames,
  type AuditFilterState,
  type AuditPage,
  type Person,
} from "@/lib/audit";
import { downloadBlob } from "@/lib/export";
import { qk } from "@/lib/query-keys";
import { formatAgo } from "@/lib/relative-time";
import { useSession } from "@/lib/session";
import { useMembers } from "@/lib/use-members";

const PAGE_SIZE = 50;
const ANY = "any";

/** Agent connections and API keys by name, revoked ones too: the log goes back further than they do. */
function useActorNames(orgId: string) {
  const { client } = useSession();
  return useQuery({
    queryKey: qk.auditActors(orgId),
    queryFn: async () => {
      const [agents, keys] = await Promise.all([
        client.agents.listAll(orgId).then((r) => r.connections, () => []),
        (async () => {
          const all = [];
          let cursor: string | null = null;
          for (let i = 0; i < 10; i++) {
            const page: Awaited<ReturnType<typeof client.apiKeys.listPage>> = await client.apiKeys.listPage(orgId, { limit: 100, ...(cursor ? { cursor } : {}) });
            all.push(...page.apiKeys);
            cursor = page.nextCursor;
            if (!cursor) break;
          }
          return all;
        })().catch(() => []),
      ]);
      return { agents, keys };
    },
    staleTime: 60_000,
  });
}

/** KT-5: what people did in the workspace, for its owners and admins. */
export function AuditSection() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const [filters, setFilters] = React.useState<AuditFilterState>(NO_AUDIT_FILTERS);
  const query = React.useMemo(() => auditQuery(filters), [filters]);
  const actors = useActorNames(workspace.id);
  const names = React.useMemo(() => actorNames(actors.data?.agents, actors.data?.keys), [actors.data]);

  const page = React.useCallback(
    (cursor: string | null, limit: number): Promise<AuditPage> =>
      client.events.listAuditEntriesPage(workspace.id, { by: "org", limit, ...query, ...(cursor ? { cursor } : {}) }),
    [client, workspace.id, query],
  );
  const log = useInfiniteQuery({
    queryKey: qk.audit(workspace.id, query),
    queryFn: ({ pageParam }) => page(pageParam, PAGE_SIZE),
    initialPageParam: null as string | null,
    getNextPageParam: (last: AuditPage) => last.cursor,
  });
  const entries = React.useMemo(() => (log.data?.pages ?? []).flatMap((p) => p.entries), [log.data]);

  const [seen, setSeen] = React.useState<readonly Person[]>([]);
  React.useEffect(() => setSeen((was) => addSeen(was, entries)), [entries]);

  // The next page is asked for as the end of the list comes into view.
  const end = React.useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = log;
  React.useEffect(() => {
    const el = end.current;
    if (!el || !hasNextPage || isFetchingNextPage || isFetchNextPageError) return;
    const seen = new IntersectionObserver((hits) => hits.some((h) => h.isIntersecting) && void fetchNextPage(), { rootMargin: "300px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  return (
    <div>
      <p className="text-sm text-muted-foreground">Who shared, published, invited and changed settings. Edits to a page are in its history.</p>
      <Filters filters={filters} onChange={setFilters} seen={seen} agents={actors.data?.agents ?? []} keys={actors.data?.keys ?? []} />
      <div className="mt-3 flex items-center gap-2">
        {hasFilters(filters) ? (
          <Button variant="quiet" size="sm" onClick={() => setFilters(NO_AUDIT_FILTERS)}>
            Clear filters
          </Button>
        ) : null}
        <ExportButton page={page} names={names} empty={entries.length === 0} />
      </div>
      {log.isLoading ? (
        <div aria-busy className="mt-4 space-y-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-5 w-full" />
          ))}
        </div>
      ) : log.data === undefined ? (
        <div className="mt-5">
          <p className="text-muted-foreground">Couldn&apos;t load the audit log.</p>
          <Button variant="secondary" className="mt-3" onClick={() => void log.refetch()}>
            Try again
          </Button>
        </div>
      ) : entries.length === 0 ? (
        <p className="mt-5 text-faint">{hasFilters(filters) ? "Nothing matches these filters." : "Nothing yet."}</p>
      ) : (
        <ul className="mt-3">
          {entries.map((entry) => {
            const said = auditText(entry, workspace.slug);
            return (
              <li key={entry.id} className="flex items-baseline gap-3 border-b py-2.5 text-sm">
                <p className="min-w-0 flex-1 break-words">
                  <span className="font-medium">{actorLabel(entry, names)}</span>{" "}
                  <span className="text-muted-foreground">
                    {said.before}
                    {said.link ? (
                      <Link href={said.link.href} className="text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground">
                        {said.link.text}
                      </Link>
                    ) : null}
                    {said.after}
                  </span>
                </p>
                <time dateTime={entry.occurredAt} title={new Date(entry.occurredAt).toLocaleString()} className="shrink-0 text-xs text-faint">
                  {formatAgo(entry.occurredAt)}
                </time>
              </li>
            );
          })}
        </ul>
      )}
      <div ref={end} aria-hidden />
      {hasNextPage ? (
        <Button variant="quiet" className="mt-3" loading={isFetchingNextPage} onClick={() => void fetchNextPage()}>
          {isFetchNextPageError ? "Couldn't load more. Try again" : "Show more"}
        </Button>
      ) : null}
    </div>
  );
}

function Filters({
  filters,
  onChange,
  seen,
  agents,
  keys,
}: {
  filters: AuditFilterState;
  onChange: (next: AuditFilterState) => void;
  seen: readonly Person[];
  agents: ReadonlyArray<{ id: string; name: string }>;
  keys: ReadonlyArray<{ id: string; label: string; servicePrincipal: { subjectId: string } }>;
}) {
  const { workspace } = useFrame();
  const members = useMembers(workspace.id);
  const inside = (members.data ?? [])
    .filter((m) => m.subjectType === "user")
    .map((m) => ({ id: m.subjectId, name: m.displayName?.trim() || m.email || "A member" }));
  const people = [...inside, ...seen.filter((p) => !inside.some((m) => m.id === p.id))]
    .sort((a, b) => a.name.localeCompare(b.name));
  const others = [
    ...agents.map((a) => ({ id: a.id, name: `${a.name} (agent)` })),
    ...keys.map((k) => ({ id: k.servicePrincipal.subjectId, name: `${k.label} (API key)` })),
  ];
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      <Select value={filters.person ?? ANY} onValueChange={(v) => onChange({ ...filters, person: v === ANY ? null : v })}>
        <SelectTrigger aria-label="Person" className="max-w-[200px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>Everyone</SelectItem>
          {[...people, ...others].map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={filters.kind ?? ANY} onValueChange={(v) => onChange({ ...filters, kind: v === ANY ? null : (v as AuditKind) })}>
        <SelectTrigger aria-label="Type">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>All types</SelectItem>
          {AUDIT_KINDS.map((k) => (
            <SelectItem key={k} value={k}>
              {AUDIT_KIND_LABELS[k]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        type="date"
        aria-label="From"
        value={filters.from}
        max={filters.to || undefined}
        onChange={(e) => onChange({ ...filters, from: e.target.value })}
        className="h-8 w-[152px] touch:h-10 touch:w-[168px]"
      />
      <span className="text-sm text-faint">to</span>
      <Input
        type="date"
        aria-label="To"
        value={filters.to}
        min={filters.from || undefined}
        onChange={(e) => onChange({ ...filters, to: e.target.value })}
        className="h-8 w-[152px] touch:h-10 touch:w-[168px]"
      />
    </div>
  );
}

function ExportButton({ page, names, empty }: { page: (cursor: string | null, limit: number) => Promise<AuditPage>; names: ActorNames; empty: boolean }) {
  const { toast } = useToast();
  const [count, setCount] = React.useState<number | null>(null);
  // Leaving the section stops the export.
  const gone = React.useRef(false);
  React.useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  const run = async () => {
    setCount(0);
    try {
      const { entries, more } = await collectAudit((cursor) => page(cursor, 100), { onProgress: setCount, stopped: () => gone.current });
      if (gone.current) return;
      downloadBlob(new Blob([auditCsv(entries, names)], { type: "text/csv;charset=utf-8" }), `audit-log-${new Date().toISOString().slice(0, 10)}.csv`);
      if (more) toast(`Exported the newest ${AUDIT_EXPORT_MAX.toLocaleString()} entries. Narrow the dates for older ones.`);
    } catch {
      toast("Couldn't export the audit log");
    } finally {
      setCount(null);
    }
  };
  return (
    <>
      <Button variant="secondary" size="sm" disabled={empty} loading={count !== null} onClick={() => void run()}>
        Export CSV
      </Button>
      {count ? (
        <span role="status" className="text-xs text-faint">
          {count.toLocaleString()} entries
        </span>
      ) : null}
    </>
  );
}
