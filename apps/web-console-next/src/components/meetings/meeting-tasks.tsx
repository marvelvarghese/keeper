"use client";

// KE-4: under a meeting's notes, the action items that are not tasks yet, with
// a tick each. The member's own went to their Tasks when the notes were
// written; other people's are added only when someone ticks them.

import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ActionItemsResponse } from "@saas/contracts/knowledge";
import type { PublicMeeting } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { addTasksLabel, thereLine } from "@/lib/knowledge";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

export function MeetingTasks({ meeting }: { meeting: PublicMeeting }) {
  const { workspace, user } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const orgId = workspace.id;
  const names = user?.displayName ? [user.displayName] : [];
  const key = qk.actionItems(orgId, meeting.id, meeting.notesAt ?? null);
  const items = useQuery<ActionItemsResponse>({
    queryKey: key,
    queryFn: () => client.meetings.actionItems(orgId, meeting.id, names),
    enabled: Boolean(meeting.notesAt),
    staleTime: 30_000,
    retry: 1,
  });
  const [ticked, setTicked] = React.useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = React.useState(false);
  const place = items.data?.place;
  if (!items.data || !place) return null;
  const open = items.data.items.filter((i) => i.state === "new");
  const there = thereLine(items.data.items.filter((i) => i.state === "there").length);
  if (open.length === 0 && !there) return null;
  const chosen = open.filter((i) => ticked.has(i.key));

  const add = async () => {
    setAdding(true);
    try {
      qc.setQueryData(key, await client.meetings.addActionItems(orgId, meeting.id, { keys: chosen.map((i) => i.key), names }));
      setTicked(new Set());
      void qc.invalidateQueries({ queryKey: ["databases", orgId] });
    } catch {
      toast("Couldn't add them. Try again.");
      void items.refetch();
    } finally {
      setAdding(false);
    }
  };
  const toggle = (item: string) =>
    setTicked((was) => {
      const next = new Set(was);
      if (!next.delete(item)) next.add(item);
      return next;
    });

  return (
    <section aria-labelledby="meeting-tasks" className="mb-6 mt-5 border-t pt-4 text-[15px]">
      <h2 id="meeting-tasks" className="flex flex-wrap items-baseline gap-x-2 font-semibold">
        <Link href={pagePath(workspace.slug, place.databaseId)} className="underline decoration-input underline-offset-[3px] hover:decoration-foreground">
          {place.title || "Tasks"}
        </Link>
        {there ? <span className="text-sm font-normal text-muted-foreground">{there}</span> : null}
      </h2>
      {open.length > 0 ? (
        <>
          <ul className="mt-1.5">
            {open.map((item) => (
              <li key={item.key}>
                <label className="flex min-h-9 cursor-pointer items-start gap-2.5 rounded-sm py-1.5 hover:bg-hover touch:min-h-11 touch:py-2.5">
                  <input type="checkbox" checked={ticked.has(item.key)} disabled={adding} onChange={() => toggle(item.key)} className="mt-1 h-4 w-4 shrink-0 accent-foreground" />
                  <span className="min-w-0">
                    {item.task} <span className="text-muted-foreground">{item.owner}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <Button size="sm" variant="secondary" className="mt-2" loading={adding} disabled={chosen.length === 0} onClick={() => void add()}>
            {addTasksLabel(chosen.length, place.title)}
          </Button>
        </>
      ) : null}
    </section>
  );
}
