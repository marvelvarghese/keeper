"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { PublicTodo } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { useKnowledge } from "@/components/knowledge/use-knowledge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { pagePath } from "@/lib/routes";
import { isLate, leftLabel, localDay, momentHash, nextDay, orderTodos } from "@/lib/todos";
import { HOME_HEADING } from "./home-view";
import { useTodoActions, useTodos } from "./use-todos";

/**
 * Home → To do today (KG-27): the member's open to-dos due today or before,
 * and those finished today. Each one from a meeting opens it at the moment it
 * was said; one can be ticked off, moved to tomorrow (with Undo), or added.
 */
export function HomeTodos({ now }: { now: Date }) {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const today = localDay(now);
  const todos = useTodos(orgId, today);
  const { update, create } = useTodoActions(orgId, today);
  const { toast } = useToast();
  // KE-4: with a Tasks database, action items go there instead.
  const inTasks = useKnowledge(orgId).data?.roles.tasks.state === "on";
  const [draft, setDraft] = React.useState("");

  const list = orderTodos(todos.data?.todos ?? []);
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
    <section className="mt-11" aria-labelledby="todos-heading">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 id="todos-heading" className={HOME_HEADING}>
          To do today
        </h2>
        {list.length > 0 ? <span className="text-sm text-muted-foreground">{leftLabel(list)}</span> : null}
      </div>
      {todos.isLoading ? (
        <div className="space-y-2" aria-busy>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-11 w-full rounded-xl" />
          ))}
        </div>
      ) : (
        <ul className="-mx-3 space-y-0.5">
          {list.map((todo) => (
            <li
              key={todo.id}
              id={`todo-${todo.id}`}
              className="group/todo flex items-start gap-3.5 rounded-xl px-3 py-2 hover:bg-hover"
            >
              <input
                type="checkbox"
                aria-label={`Done: ${todo.text}`}
                checked={todo.doneAt !== null}
                onChange={(e) => update.mutate({ id: todo.id, patch: { done: e.target.checked } })}
                className="mt-px h-[22px] w-[22px] shrink-0 accent-primary"
              />
              <span className="min-w-0 flex-1">
                <span className={cn("block text-base", todo.doneAt ? "text-muted-foreground line-through" : "text-foreground")}>{todo.text}</span>
                {todo.source ? (
                  <Link
                    href={`${pagePath(workspace.slug, todo.source.pageId)}${momentHash(todo.source.ms)}`}
                    className="text-sm text-muted-foreground hover:text-foreground hover:underline"
                  >
                    From {todo.source.title || "a meeting"}
                  </Link>
                ) : null}
              </span>
              {isLate(todo, today) ? <span className="shrink-0 rounded-[7px] bg-[var(--ink-late-bg)] px-2 py-0.5 text-[13px] font-bold text-[var(--ink-late)]">Late</span> : null}
              {!todo.doneAt ? (
                <button
                  type="button"
                  onClick={() => moveToTomorrow(todo)}
                  aria-label={`Move to tomorrow: ${todo.text}`}
                  title="Move to tomorrow"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] text-muted-foreground opacity-0 transition-opacity hover:bg-selected hover:text-foreground focus-visible:opacity-100 group-hover/todo:opacity-100 touch:opacity-100"
                >
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </button>
              ) : null}
            </li>
          ))}
          {list.length === 0 ? (
            <li className="px-3 py-2 text-[15px] text-faint">Nothing due today.{inTasks ? "" : " Action items that name you after Enhance land here."}</li>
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
          className="h-11 min-w-0 flex-1 rounded-xl border-[1.5px] border-input bg-transparent px-3.5 text-base text-foreground outline-none placeholder:text-faint focus:border-primary focus:ring-2 focus:ring-ring/35"
        />
        <Button
          type="submit"
          variant="secondary"
          className="h-11 rounded-xl border-0 bg-selected px-[18px] text-[15px] font-semibold hover:bg-hover"
          disabled={!draft.trim()}
          loading={create.isPending}
        >
          Add
        </Button>
      </form>
    </section>
  );
}
