"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { PublicTodo } from "@saas/contracts/meetings";
import { useFrame } from "@/components/app/frame-context";
import { useKnowledge } from "@/components/knowledge/use-knowledge";
import { SwipeRow } from "@/components/phone/swipe-row";
import { usePhone } from "@/components/phone/use-phone";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { pagePath } from "@/lib/routes";
import { dueLabel } from "@/lib/my-tasks";
import { isLate, leftLabel, localDay, momentHash, nextDay, splitTodos } from "@/lib/todos";
import { HOME_HEADING } from "./home-view";
import { useTodoActions, useTodos } from "./use-todos";

/**
 * Home → To do today (KG-27, KE-5): the member's one list. What is due today
 * or before and what they finished today, then their other open tasks, from
 * every database that names them. One can be ticked off, moved to tomorrow
 * (with Undo), or added; one from a meeting opens it at the moment it was said.
 */
export function HomeTodos({ now }: { now: Date }) {
  const { workspace } = useFrame();
  const orgId = workspace.id;
  const today = localDay(now);
  const todos = useTodos(orgId, today);
  const { update, add } = useTodoActions(orgId, today);
  const { toast } = useToast();
  // KE-4: with a Tasks database, action items go there.
  const inTasks = useKnowledge(orgId).data?.roles.tasks.state === "on";
  const [draft, setDraft] = React.useState("");

  if (todos.isError && !todos.data) return null;
  const list = splitTodos(todos.data?.todos ?? [], today);

  const tick = (todo: PublicTodo, done: boolean) => update.mutate({ id: todo.id, patch: { done } });
  const moveToTomorrow = (todo: PublicTodo) => {
    const was = todo.dueDay;
    update.mutate({ id: todo.id, patch: { dueDay: nextDay(today) } });
    toast("Moved to tomorrow", was ? { action: { label: "Undo", onSelect: () => update.mutate({ id: todo.id, patch: { dueDay: was } }) } } : undefined);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    add(text);
  };

  return (
    <section className="home-part mt-11" aria-labelledby="todos-heading">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 id="todos-heading" className={HOME_HEADING}>
          To do today
        </h2>
        {list.today.length > 0 ? <span className="text-sm text-muted-foreground">{leftLabel(list.today)}</span> : null}
      </div>
      {todos.isLoading ? (
        <div className="space-y-2" aria-busy>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-11 w-full rounded-xl" />
          ))}
        </div>
      ) : (
        <ul className="todo-list -mx-3 space-y-0.5">
          {list.today.map((todo) => (
            <Row key={todo.id} todo={todo} slug={workspace.slug} today={today} now={now} onTick={tick} onTomorrow={todo.doneAt ? null : moveToTomorrow} />
          ))}
          {list.today.length === 0 ? (
            <li className="px-3 py-2 text-[15px] text-faint">Nothing due today.{inTasks ? "" : " Action items that name you after Enhance land here."}</li>
          ) : null}
        </ul>
      )}
      <form onSubmit={submit} className="mt-2 flex gap-2">
        <label htmlFor="todo-add" className="sr-only">
          Add something for today
        </label>
        <input
          id="todo-add"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Add something for today"
          maxLength={500}
          className="phone-field h-11 min-w-0 flex-1 rounded-xl border-[1.5px] border-input bg-transparent px-3.5 text-base text-foreground outline-none placeholder:text-faint focus:border-primary focus:ring-2 focus:ring-ring/35"
        />
        <Button type="submit" variant="secondary" className="h-11 rounded-xl border-0 bg-selected px-[18px] text-[15px] font-semibold hover:bg-hover" disabled={!draft.trim()}>
          Add
        </Button>
      </form>
      {list.later.length > 0 ? (
        <>
          <h3 className="phone-group mb-1 mt-6 text-sm font-semibold text-muted-foreground">Later</h3>
          <ul className="todo-list -mx-3 space-y-0.5">
            {list.later.map((todo) => (
              <Row key={todo.id} todo={todo} slug={workspace.slug} today={today} now={now} onTick={tick} onTomorrow={null} />
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function Row({
  todo,
  slug,
  today,
  now,
  onTick,
  onTomorrow,
}: {
  todo: PublicTodo;
  slug: string;
  today: string;
  now: Date;
  onTick: (todo: PublicTodo, done: boolean) => void;
  onTomorrow: ((todo: PublicTodo) => void) | null;
}) {
  const { task, source } = todo;
  const text = todo.text || "Untitled";
  const small = "text-sm text-muted-foreground hover:text-foreground hover:underline";
  const phone = usePhone();
  const row = (
    <div id={`todo-${todo.id}`} className="todo group/todo flex items-start gap-3.5 rounded-xl px-3 py-2 hover:bg-hover">
      <input
        type="checkbox"
        aria-label={`Done: ${text}`}
        checked={todo.doneAt !== null}
        onChange={(e) => onTick(todo, e.target.checked)}
        className="todo-tick mt-px h-[22px] w-[22px] shrink-0 accent-primary"
      />
      <span className="todo-words min-w-0 flex-1">
        <span className={cn("block break-words text-base", todo.doneAt ? "text-muted-foreground line-through" : "text-foreground")}>
          {task ? (
            <Link href={`${pagePath(slug, task.databaseId)}?peek=${task.pageId}`} className="hover:underline">
              {text}
            </Link>
          ) : (
            text
          )}
        </span>
        {source ? (
          <Link href={`${pagePath(slug, source.pageId)}${momentHash(source.ms)}`} className={small}>
            From {source.title || "a meeting"}
          </Link>
        ) : task && !task.own ? (
          <Link href={pagePath(slug, task.databaseId)} className={small}>
            {task.databaseTitle || "Untitled"}
          </Link>
        ) : null}
      </span>
      {isLate(todo, today) ? <span className="todo-late shrink-0 rounded-[7px] bg-[var(--ink-late-bg)] px-2 py-0.5 text-[13px] font-bold text-[var(--ink-late)]">Late</span> : null}
      {!todo.doneAt && todo.dueDay && todo.dueDay > today ? <span className="shrink-0 pt-0.5 text-sm text-muted-foreground">{dueLabel({ start: todo.dueDay }, now)}</span> : null}
      {onTomorrow ? (
        <button
          type="button"
          onClick={() => onTomorrow(todo)}
          aria-label={`Move to tomorrow: ${text}`}
          title="Move to tomorrow"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] max-md:hidden text-muted-foreground opacity-0 transition-opacity hover:bg-selected hover:text-foreground focus-visible:opacity-100 group-hover/todo:opacity-100 touch:opacity-100"
        >
          <ArrowRight className="h-4 w-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
  if (!phone || !onTomorrow) return <li>{row}</li>;
  // KZ-20: a finger slides it aside, as it does a page's row.
  return (
    <li>
      <SwipeRow
        actions={(close) => (
          <button
            type="button"
            className="line-favorite line-wide"
            aria-label={`Move to tomorrow: ${text}`}
            onClick={() => {
              close();
              onTomorrow(todo);
            }}
          >
            <ArrowRight className="h-5 w-5" aria-hidden />
            Tomorrow
          </button>
        )}
      >
        {row}
      </SwipeRow>
    </li>
  );
}
