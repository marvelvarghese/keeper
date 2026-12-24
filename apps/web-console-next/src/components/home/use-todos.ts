"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ListTodosResponse, PublicTodo, UpdateTodoRequest } from "@saas/contracts/meetings";
import { useToast } from "@/components/ui/toast";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { tzOffsetMinutes } from "@/lib/todos";

/** One being added, until the server has it. */
const NEW = "todo_new_";
export const isBeingAdded = (todo: PublicTodo) => todo.id.startsWith(NEW);

/** KG-27: the member's to-dos for `day` (theirs) and, since KE-5, every open task of theirs; refreshed when Home or the tab comes back. */
export function useTodos(orgId: string, day: string) {
  const { client } = useSession();
  return useQuery<ListTodosResponse>({
    queryKey: qk.todos(orgId, day),
    queryFn: () => client.meetings.todos.list(orgId, day, tzOffsetMinutes(new Date()), { all: true }),
    staleTime: 30_000,
    // Its tasks are changed in their databases too.
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
}

/** Change, add and remove to-dos, shown at once and put back if the server refuses. */
export function useTodoActions(orgId: string, day: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = qk.todos(orgId, day);
  const setList = (fn: (todos: PublicTodo[]) => PublicTodo[]) =>
    qc.setQueryData<ListTodosResponse>(key, (data) => (data ? { todos: fn(data.todos) } : data));

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateTodoRequest }) => client.meetings.todos.update(orgId, id, patch),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<ListTodosResponse>(key);
      setList((todos) =>
        todos.map((t) =>
          t.id === id
            ? {
                ...t,
                ...(patch.text !== undefined ? { text: patch.text } : {}),
                ...(patch.dueDay !== undefined ? { dueDay: patch.dueDay } : {}),
                ...(patch.done !== undefined ? { doneAt: patch.done ? new Date().toISOString() : null } : {}),
              }
            : t,
        ),
      );
      return { before };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.before) qc.setQueryData(key, ctx.before);
      toast("Couldn't save that change");
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: [...qk.meetings(orgId), "todos"] });
      void qc.invalidateQueries({ queryKey: ["databases", orgId] });
      // KG-28: the brief is written from the to-dos.
      void qc.invalidateQueries({ queryKey: [...qk.meetings(orgId), "day"] });
    },
  });

  const create = useMutation({
    mutationFn: ({ text }: { text: string; id: string }) => client.meetings.todos.create(orgId, { text, dueDay: day }),
    // Shown as it is added; it can be ticked once the server has it.
    onMutate: async ({ text, id }) => {
      await qc.cancelQueries({ queryKey: key });
      setList((todos) => [...todos, { id, text, origin: "member", source: null, dueDay: day, doneAt: null, createdAt: new Date().toISOString() }]);
    },
    onSuccess: (res, { id }) => {
      setList((todos) => todos.map((t) => (t.id === id ? res.todo : t)));
      void qc.invalidateQueries({ queryKey: ["databases", orgId] });
      void qc.invalidateQueries({ queryKey: [...qk.meetings(orgId), "day"] });
    },
    onError: (_err, { id }) => {
      setList((todos) => todos.filter((t) => t.id !== id));
      toast("Couldn't add that");
    },
  });

  const add = (text: string) => create.mutate({ text, id: `${NEW}${crypto.randomUUID()}` });

  return { update, add };
}
