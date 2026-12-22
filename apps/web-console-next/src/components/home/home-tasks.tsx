"use client";

// KD-11: Home's My tasks — the open rows that name the member, from every
// database: status dot, title, database name in faint text, due date on the
// right, overdue in the danger colour. With no tasks the section is absent.

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { MyTasksResponse } from "@saas/contracts/databases";
import { useFrame } from "@/components/app/frame-context";
import { useSession } from "@/lib/session";
import { pagePath } from "@/lib/routes";
import { cn } from "@/lib/cn";
import { dueLabel, isOverdue } from "@/lib/my-tasks";
import { HOME_HEADING } from "./home-view";

const GROUP_DOT: Record<string, string> = {
  "To-do": "border border-muted-foreground bg-transparent",
  "In progress": "bg-[#5b84b8]",
  Complete: "bg-[#5f9a6e]",
};

export function useMyTasks(orgId: string) {
  const { client } = useSession();
  return useQuery<MyTasksResponse>({
    queryKey: ["databases", orgId, "my-tasks"],
    queryFn: () => client.databases.myTasks(orgId),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
}

export function HomeTasks({ now }: { now: Date }) {
  const { workspace } = useFrame();
  const q = useMyTasks(workspace.id);
  const tasks = q.data?.tasks ?? [];
  if (tasks.length === 0) return null;
  return (
    <section className="mt-11" aria-labelledby="tasks-heading">
      <h2 id="tasks-heading" className={cn(HOME_HEADING, "mb-2")}>
        My tasks
      </h2>
      <ul className="-mx-3 space-y-0.5">
        {tasks.map((task) => {
          const late = isOverdue(task.due, now);
          return (
            <li key={task.id}>
              <Link
                href={`${pagePath(workspace.slug, task.databaseId)}?peek=${task.id}`}
                className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-base hover:bg-hover"
              >
                <span
                  aria-hidden
                  className={cn("h-2.5 w-2.5 shrink-0 rounded-full", GROUP_DOT[task.status?.group ?? "To-do"])}
                />
                <span className={cn("min-w-0 truncate font-semibold", !task.title && "text-faint")}>{task.title || "Untitled"}</span>
                <span className="min-w-0 flex-1 truncate text-sm text-faint">{task.databaseTitle || "Untitled"}</span>
                {task.due ? (
                  <span className={cn("shrink-0 text-sm", late ? "font-medium text-[var(--ink-late)]" : "text-muted-foreground")}>
                    {late ? <span className="sr-only">Overdue: </span> : null}
                    {dueLabel(task.due, now)}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
