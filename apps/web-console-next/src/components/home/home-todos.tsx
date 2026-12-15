"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { PublicTodo } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { pagePath } from "@/lib/routes";
import { isLate, leftLabel, localDay, momentHash, nextDay, orderTodos } from "@/lib/todos";
import { useTodoActions, useTodos } from "./use-todos";

/**
 * Home → To do today (KG-27): the member's open to-dos due today or before,
 * and those finished today. Each one from a meeting opens it at the moment it
 * was said; one can be ticked off, moved to tomorrow (with Undo), or added.
 */
export function HomeTodos({ now, highlight = null }: { now: Date; highlight?: string | null }) {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const today = localDay(now);
  const todos = useTodos(orgId, today);
  const { update, create } = useTodoActions(orgId, today);
  const { toast } = useToast();
  const [draft, setDraft] = React.useState("");

  const list = orderTodos(todos.data?.todos ?? []);
  // KG-29: bring the to-do picked on the day strip into view.
  React.useEffect(() => {
    if (!highlight) return;
    document.getElementById(`todo-${highlight}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [highlight]);
  if (todos.isError) return null;

  const moveToTomorrow = (todo: PublicTodo) => {
    update.mutate({ id: todo.id, patch: { dueDay: nextDay(today) } });
    toast("Moved to tomorrow", {
      action: { label: "Undo", onSelect: () => update.mutate({ id: todo.id, patch: { dueDay: todo.dueDay } }) },
    });
  };

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    create.mutate(text);
  };

  return (
    <section className="mt-12" aria-labelledby="todos-heading">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 id="todos-heading" className="text-xs font-medium text-muted-foreground">
          To do today
        </h2>
        {list.length > 0 ? <span className="text-xs text-faint">{leftLabel(list)}</span> : null}
      </div>
      {todos.isLoading ? (
        <div className="space-y-2" aria-busy>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-8 w-full rounded-sm" />
          ))}
        </div>
      ) : (
        <ul className="-mx-2">
          {list.map((todo) => (
            <li
              key={todo.id}
              id={`todo-${todo.id}`}
              className={cn(
                "group/todo flex items-start gap-2.5 rounded-sm px-2 py-1.5 hover:bg-hover",
                highlight === todo.id && "bg-selected ring-1 ring-primary/40",
              )}
            >
              <input
                type="checkbox"
                aria-label={`Done: ${todo.text}`}
                checked={todo.doneAt !== null}
                onChange={(e) => update.mutate({ id: todo.id, patch: { done: e.target.checked } })}
                className="mt-[3px] h-3.5 w-3.5 shrink-0 accent-primary touch:h-5 touch:w-5"
              />
              <span className="min-w-0 flex-1">
                <span className={cn("block text-sm", todo.doneAt ? "text-faint line-through" : "text-foreground")}>{todo.text}</span>
                {todo.source ? (
                  <Link
                    href={`${pagePath(workspace.slug, todo.source.pageId)}${momentHash(todo.source.ms)}`}
                    className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                  >
                    From {todo.source.title || "a meeting"}
                  </Link>
                ) : null}
              </span>
              {isLate(todo, today) ? <span className="shrink-0 pt-0.5 text-xs font-medium text-destructive-strong">Late</span> : null}
              {!todo.doneAt ? (
                <button
                  type="button"
                  onClick={() => moveToTomorrow(todo)}
                  aria-label={`Move to tomorrow: ${todo.text}`}
                  title="Move to tomorrow"
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity hover:bg-selected hover:text-foreground focus-visible:opacity-100 group-hover/todo:opacity-100 touch:opacity-100"
                >
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </button>
              ) : null}
            </li>
          ))}
          {list.length === 0 ? (
            <li className="px-2 py-1.5 text-sm text-faint">Nothing due today. Action items that name you after Enhance land here.</li>
          ) : null}
        </ul>
      )}
      <form onSubmit={add} className="mt-2 flex gap-2">
        <label htmlFor="todo-add" className="sr-only">
          Add something for today
        </label>
        <input
          id="todo-add"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Add something for today"
          maxLength={500}
          className="h-8 min-w-0 flex-1 rounded-sm border border-input bg-transparent px-2.5 text-base text-foreground outline-none placeholder:text-faint focus:border-primary focus:ring-2 focus:ring-ring/35 md:text-sm touch:h-10"
        />
        <Button type="submit" variant="secondary" disabled={!draft.trim()} loading={create.isPending}>
          Add
        </Button>
      </form>
    </section>
  );
}
