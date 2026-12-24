"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { KNOWLEDGE_COLUMNS, KNOWLEDGE_ERROR_CODES, KNOWLEDGE_ROLES, fitsColumn, matchColumns, missingRequired, type KnowledgeResponse, type KnowledgeRole } from "@saas/contracts/knowledge";
import { KeeperError } from "@saas/sdk";
import { useFrame } from "@/components/app/frame-context";
import { useAddPast, useKnowledge, useKnowledgeChange, useMeetingPeople } from "@/components/knowledge/use-knowledge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { AboutMe } from "./about-me";
import { fillingLine, offersPast, pastQuestion, ROLE_LABELS, roleLine, startLabel } from "@/lib/knowledge";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/** KE-1: which databases hold the member's people, companies and tasks. Each member's own. */
export function KnowledgeSection() {
  const { workspace } = useFrame();
  const { client } = useSession();
  const { toast } = useToast();
  const knowledge = useKnowledge(workspace.id);
  const { run, busy } = useKnowledgeChange(workspace.id);
  const people = useMeetingPeople(workspace.id);
  const { add, adding } = useAddPast(workspace.id);
  const [choosing, setChoosing] = React.useState<KnowledgeRole | null>(null);

  if (knowledge.isLoading)
    return (
      <div aria-busy className="space-y-3">
        {KNOWLEDGE_ROLES.map((r) => (
          <Skeleton key={r} className="h-12 w-full" />
        ))}
      </div>
    );
  if (!knowledge.data)
    return (
      <div>
        <p className="text-muted-foreground">Couldn&apos;t load your databases.</p>
        <Button variant="secondary" className="mt-3" onClick={() => void knowledge.refetch()}>
          Try again
        </Button>
      </div>
    );

  const { roles, canSetUp } = knowledge.data;
  const attempt = (change: () => Promise<KnowledgeResponse>) => void run(change).catch(() => toast("Couldn't save the change"));
  const filling = fillingLine(knowledge.data, people.data);
  return (
    <div>
      {filling ? <p className="mb-2 text-sm text-muted-foreground">{filling}</p> : null}
      <ul>
        {KNOWLEDGE_ROLES.map((role) => {
          const now = roles[role];
          return (
            <li key={role} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b py-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="truncate text-sm font-medium">
                  {now.databaseId ? (
                    <Link href={pagePath(workspace.slug, now.databaseId)} className="underline decoration-input underline-offset-[3px] hover:decoration-foreground">
                      {now.title || "Untitled"}
                    </Link>
                  ) : (
                    ROLE_LABELS[role]
                  )}
                </p>
                <p className="text-sm text-muted-foreground">
                  {roleLine(role, now)}
                  {now.databaseId && now.shared && !now.waiting ? ". Other people can open it" : ""}
                </p>
              </div>
              {canSetUp || now.databaseId ? (
                <div className="flex gap-2">
                  <Button size="sm" variant="quiet" disabled={busy} onClick={() => setChoosing(role)} aria-label={`Use another database for ${ROLE_LABELS[role].toLowerCase()}`}>
                    Use another
                  </Button>
                  {now.waiting ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => attempt(() => client.knowledge.use(workspace.id, role, { databaseId: now.databaseId!, columns: now.columns, allowShared: true }))}
                      aria-label={`Add to ${ROLE_LABELS[role].toLowerCase()} anyway`}
                    >
                      Add anyway
                    </Button>
                  ) : null}
                  {now.state === "on" ? (
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => attempt(() => client.knowledge.stop(workspace.id, role))} aria-label={`Turn off ${ROLE_LABELS[role].toLowerCase()}`}>
                      Turn off
                    </Button>
                  ) : canSetUp ? (
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => attempt(() => client.knowledge.setUp(workspace.id, { roles: [role] }))} aria-label={`${startLabel(now)}: ${ROLE_LABELS[role].toLowerCase()}`}>
                      {startLabel(now)}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {people.data && offersPast(knowledge.data, people.data) ? (
        <Button size="sm" variant="secondary" className="mt-4" loading={adding} onClick={() => void add()}>
          {pastQuestion(people.data.past)}
        </Button>
      ) : null}
      {knowledge.data.about ? <AboutMe about={knowledge.data.about} canSetUp={canSetUp} busy={busy} run={run} /> : null}
      {choosing ? <UseDatabase key={choosing} role={choosing} knowledge={knowledge.data} run={run} onClose={() => setChoosing(null)} /> : null}
    </div>
  );
}

const NONE = "none";

/** Pick a database and say which of its columns are which; they are matched by name to start with. */
function UseDatabase({
  role,
  knowledge,
  run,
  onClose,
}: {
  role: KnowledgeRole;
  knowledge: KnowledgeResponse;
  run: (change: () => Promise<KnowledgeResponse>) => Promise<KnowledgeResponse>;
  onClose: () => void;
}) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const { toast } = useToast();
  const orgId = workspace.id;
  const [databaseId, setDatabaseId] = React.useState("");
  const [chosen, setChosen] = React.useState<Record<string, string>>({});
  const [saving, setSaving] = React.useState(false);
  const [asking, setAsking] = React.useState(false);

  const others = Object.fromEntries(KNOWLEDGE_ROLES.filter((r) => r !== role).map((r) => [r, knowledge.roles[r].databaseId])) as Partial<Record<KnowledgeRole, string | null>>;
  const databases = useQuery({
    queryKey: [...qk.pages(orgId), "databases"],
    queryFn: async () => {
      const found: Array<{ id: string; title: string }> = [];
      let cursor: string | null = null;
      // The library is every page the member can open; ten pages of it is a thousand.
      for (let i = 0; i < 10; i += 1) {
        const page = await client.pages.library(orgId, { limit: 100, ...(cursor ? { cursor } : {}) });
        found.push(...page.pages.filter((p) => p.kind === "database").map((p) => ({ id: p.id, title: p.title })));
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      return found;
    },
  });
  const shape = useQuery({
    queryKey: ["databases", orgId, databaseId, "columns"],
    queryFn: async () => (await client.databases.get(orgId, databaseId)).database.properties,
    enabled: databaseId !== "",
  });
  const properties = shape.data;
  const columns = properties ? { ...matchColumns(role, properties, others), ...chosen } : {};
  const picked = Object.fromEntries(Object.entries(columns).filter(([, v]) => v !== NONE));
  const missing = missingRequired(role, picked);

  const save = async (allowShared: boolean) => {
    setSaving(true);
    try {
      await run(() => client.knowledge.use(orgId, role, { databaseId, columns: picked, ...(allowShared ? { allowShared } : {}) }));
      onClose();
    } catch (err) {
      if (err instanceof KeeperError && err.code === KNOWLEDGE_ERROR_CODES.SHARED) setAsking(true);
      else toast(err instanceof KeeperError && err.status === 404 ? "You can't edit that database" : "Couldn't use that database");
    } finally {
      setSaving(false);
    }
  };

  const options = (databases.data ?? []).filter((d) => !Object.values(others).includes(d.id));
  return (
    <>
      <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
        <DialogContent aria-describedby={undefined} className="max-w-[440px]">
          <DialogTitle>Use another database for {ROLE_LABELS[role].toLowerCase()}</DialogTitle>
          <div className="mt-2 space-y-3">
            {databases.isLoading ? (
              <Skeleton className="h-9 w-full" />
            ) : options.length === 0 ? (
              <p className="text-sm text-muted-foreground">You have no other database here.</p>
            ) : (
              <Select
                value={databaseId}
                onValueChange={(v) => {
                  setDatabaseId(v);
                  setChosen({});
                }}
              >
                <SelectTrigger className="w-full" aria-label="Database">
                  <SelectValue placeholder="Choose a database" />
                </SelectTrigger>
                <SelectContent>
                  {options.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.title || "Untitled"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {databaseId && shape.isLoading ? <Skeleton className="h-24 w-full" /> : null}
            {databaseId && shape.isError ? <p className="text-sm text-muted-foreground">Couldn&apos;t read that database.</p> : null}
            {properties
              ? KNOWLEDGE_COLUMNS[role]
                  // A link to the other databases is made by itself.
                  .filter((c) => !c.relatesTo)
                  .map((c) => {
                    const fits = properties.filter((p) => fitsColumn(c, p, others));
                    return (
                      <div key={c.key} className="flex items-center gap-3 text-sm">
                        <span className="w-24 shrink-0">{c.name}</span>
                        <Select value={columns[c.key] ?? NONE} onValueChange={(v) => setChosen((was) => ({ ...was, [c.key]: v }))}>
                          <SelectTrigger className="min-w-0 flex-1" aria-label={`Column for ${c.name}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE}>No column</SelectItem>
                            {fits.map((p) => (
                              <SelectItem key={p.id} value={p.id}>
                                {p.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    );
                  })
              : null}
            {properties && missing.length > 0 ? <p className="text-sm text-muted-foreground">It needs a column for {missing.join(" and ").toLowerCase()}.</p> : null}
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!properties || missing.length > 0} loading={saving} onClick={() => void save(false)}>
              Use it
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Other people can open this database"
        description={
          role === "tasks"
            ? "They would see the tasks Keeper adds from your meetings, and every to-do you have or add on Home."
            : "They would see what Keeper adds from your meetings, such as who you met and their addresses."
        }
        confirmLabel="Use it anyway"
        onConfirm={() => save(true)}
      />
    </>
  );
}
