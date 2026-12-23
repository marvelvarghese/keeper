"use client";

import * as React from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChatDepth, ChatProposalOutcome, ChatScope, GetChatResponse, ListChatsResponse, PublicChatMessage } from "@saas/contracts/chat";
import { browserSocket } from "@/components/meetings/use-live-transcript";
import { applyLive, isRunning, sendFailure } from "@/lib/chat/chat";
import { ChatSocket, chatSocketUrl } from "@/lib/chat/chat-socket";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { localDay } from "@/lib/todos";

/** The member's conversations, last used first. */
export function useChats(orgId: string, enabled: boolean) {
  const { client } = useSession();
  return useInfiniteQuery<ListChatsResponse>({
    queryKey: [...qk.chats(orgId), "list"],
    queryFn: ({ pageParam }) => client.chats.list(orgId, { limit: 30, ...(pageParam ? { cursor: pageParam as string } : {}) }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
}

/**
 * One conversation: what was said, asking, and the answer as it is written.
 * The messages live in the query cache, so a conversation read once is there
 * offline; the socket writes to the same place.
 */
export function useChat(orgId: string) {
  const { client, target, token } = useSession();
  const qc = useQueryClient();
  const [chatId, setChatId] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState<string | null>(null);
  const [failure, setFailure] = React.useState<string | null>(null);
  const query = useQuery<GetChatResponse>({
    queryKey: qk.chat(orgId, chatId ?? ""),
    queryFn: async () => {
      const read = await client.chats.get(orgId, chatId!);
      // An answer still being written is ahead here of what was kept of it.
      const here = qc.getQueryData<GetChatResponse>(qk.chat(orgId, chatId!))?.messages.at(-1);
      const last = read.messages.at(-1);
      return here && last?.id === here.id && last.status === "running" ? { ...read, messages: [...read.messages.slice(0, -1), here] } : read;
    },
    enabled: chatId !== null,
    staleTime: 30_000,
  });
  const messages = React.useMemo(() => query.data?.messages ?? [], [query.data]);
  const running = isRunning(messages);
  // Counts up to follow the same answer again after the socket was lost.
  const [follow, setFollow] = React.useState(0);

  React.useEffect(() => {
    if (!chatId || !running || !token) return;
    const key = qk.chat(orgId, chatId);
    let again: ReturnType<typeof setTimeout> | null = null;
    const change = (fn: (messages: PublicChatMessage[]) => PublicChatMessage[]) =>
      qc.setQueryData<GetChatResponse>(key, (data) => (data ? { ...data, messages: fn(data.messages) } : data));
    const socket = new ChatSocket({
      url: chatSocketUrl(target.url, orgId, chatId),
      token,
      createSocket: browserSocket,
      onEvent: (event) => change((list) => applyLive(list, event)),
      onEnd: (why) => {
        // The title comes with the first question; the final answer is what was kept.
        void qc.invalidateQueries({ queryKey: qk.chats(orgId) });
        if (why === "lost") again = setTimeout(() => setFollow((n) => n + 1), 10_000);
      },
    });
    socket.open();
    const onOnline = () => setFollow((n) => n + 1);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
      if (again) clearTimeout(again);
      socket.close();
    };
  }, [chatId, running, token, target.url, orgId, qc, follow]);

  const busy = React.useRef(false);
  /** Asks, in this conversation or a new one. False when it was not taken: the words are still the member's. */
  const ask = React.useCallback(
    async (text: string, scope: ChatScope, depth: ChatDepth, fresh = false): Promise<boolean> => {
      if (busy.current) return false;
      busy.current = true;
      setFailure(null);
      setSending(text);
      let id = fresh ? null : chatId;
      let made = false;
      try {
        if (!id) {
          const chat = await client.chats.create(orgId, { scope });
          id = chat.id;
          made = true;
          qc.setQueryData<GetChatResponse>(qk.chat(orgId, id), { chat, messages: [] });
        }
        const { question, answer } = await client.chats.send(orgId, id, { text, scope, day: localDay(new Date()), depth });
        qc.setQueryData<GetChatResponse>(qk.chat(orgId, id), (data) =>
          data ? { chat: { ...data.chat, scope }, messages: [...data.messages.filter((m) => m.id !== question.id && m.id !== answer.id), question, answer] } : data,
        );
        setChatId(id);
        void qc.invalidateQueries({ queryKey: [...qk.chats(orgId), "list"] });
        return true;
      } catch (err) {
        setFailure(sendFailure(err));
        // A conversation nothing was asked in is not kept.
        if (made && id) void client.chats.delete(orgId, id).catch(() => undefined);
        return false;
      } finally {
        busy.current = false;
        setSending(null);
      }
    },
    [chatId, client, orgId, qc],
  );

  const stop = React.useCallback(async () => {
    if (!chatId) return;
    try {
      const { stopped } = await client.chats.stop(orgId, chatId);
      if (!stopped) await qc.invalidateQueries({ queryKey: qk.chat(orgId, chatId) });
    } catch {
      setFailure("Couldn't stop it. Try again.");
    }
  }, [chatId, client, orgId, qc]);

  /** Applies what an answer proposed, or undoes it (KH-4). Null when that was not answered. */
  const decide = React.useCallback(
    async (messageId: string, proposalId: string, what: "apply" | "undo"): Promise<ChatProposalOutcome | null> => {
      if (!chatId) return null;
      try {
        const { outcome, message } = await client.chats[what](orgId, chatId, messageId, proposalId);
        qc.setQueryData<GetChatResponse>(qk.chat(orgId, chatId), (data) => (data ? { ...data, messages: data.messages.map((m) => (m.id === message.id ? message : m)) } : data));
        // The page itself follows in its room; lists, rows and the sidebar are read again.
        if (outcome === "done") {
          void qc.invalidateQueries({ queryKey: qk.pages(orgId) });
          void qc.invalidateQueries({ queryKey: ["databases", orgId] });
        }
        return outcome;
      } catch {
        return null;
      }
    },
    [chatId, client, orgId, qc],
  );

  const open = React.useCallback((id: string | null) => {
    setFailure(null);
    setChatId(id);
  }, []);

  const remove = React.useCallback(
    async (id: string) => {
      await client.chats.delete(orgId, id);
      setChatId((cur) => (cur === id ? null : cur));
      qc.removeQueries({ queryKey: qk.chat(orgId, id) });
      await qc.invalidateQueries({ queryKey: [...qk.chats(orgId), "list"] });
    },
    [client, orgId, qc],
  );

  return { chat: query.data?.chat ?? null, chatId, messages, running, sending, failure, loading: chatId !== null && query.isPending, broken: query.isError && !query.data, reload: query.refetch, ask, stop, decide, open, remove };
}
