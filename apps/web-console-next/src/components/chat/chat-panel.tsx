"use client";

import * as React from "react";
import { ArrowUp, Check, ChevronDown, History, MessageCircle, Plus, Square, SquarePen, Trash2, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import type { PublicMeeting } from "@saas/contracts/meetings";
import { CHAT_TEXT_MAX_LENGTH, type ChatDepth, type ChatScope, type PublicChat } from "@saas/contracts/chat";
import type { ChatAsk } from "@/components/app/frame-context";
import { useFrame } from "@/components/app/frame-context";
import { useMeetingPrefs } from "@/components/meetings/use-meeting-prefs";
import { useWaitingForNotesCount } from "@/components/meetings/use-meetings-week";
import { usePage } from "@/components/pages/use-pages";
import { BackGlyph } from "@/components/phone/back-glyph";
import { MenuGlyph } from "@/components/phone/menu-glyph";
import { PlaceNav } from "@/components/phone/place-nav";
import { useTeamspaces } from "@/components/teamspaces/use-teamspaces";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/toast";
import { CHAT_OFF, defaultScope, sameScope, suggestions, textOf } from "@/lib/chat/chat";
import { cn } from "@/lib/cn";
import { qk } from "@/lib/query-keys";
import { formatAgo } from "@/lib/relative-time";
import { sidebarTeamspaces } from "@/lib/teamspaces";
import type { PlaceId } from "@/lib/phone/places";
import { DEPTHS, readDepth, writeDepth } from "@/lib/chat/depth";
import { promptScope } from "@/lib/chat/prompts";
import { SourceHeading } from "./source-heading";
import { Answer } from "./answer";
import { PromptMenu } from "./prompts";
import { useChat, useChats } from "./use-chat";

const PHONE = "(max-width: 767px)";
const ICON =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-40 touch:h-10 touch:w-10";

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/**
 * The chat (KH-3, design §7): in the second card (KL-1), all of the screen on
 * a phone. It stays while the member moves between pages. What it
 * asks over is said above the input, and is the page on screen until chosen.
 * On a phone it is one of the three places at the foot (KZ-2).
 */
export function ChatPanel({ pageId, ask: asked, onAskTaken, onClose, onPlace }: { pageId: string | null; ask: ChatAsk | null; onAskTaken: () => void; onClose: () => void; onPlace: (place: PlaceId) => void }) {
  const { workspace, openMenu } = useFrame();
  const orgId = workspace.id;
  const chat = useChat(orgId);
  const teamspaces = useTeamspaces(orgId).data;
  const waiting = useWaitingForNotesCount(orgId) > 0;
  const [history, setHistory] = React.useState(false);
  const [text, setText] = React.useState("");
  const [chosen, setChosen] = React.useState<ChatScope | null>(null);
  const online = React.useSyncExternalStore(subscribeOnline, () => navigator.onLine !== false, () => true);
  const scope = chosen ?? chat.chat?.scope ?? defaultScope(pageId);
  // KH-6: what the page itself knows of its meeting; nothing is asked for it here.
  const here = useQuery<PublicMeeting | null>({ queryKey: qk.meetingByPage(orgId, pageId ?? ""), queryFn: () => null, enabled: false }).data;
  const live = here?.state === "recording" && scope.kind === "page" && scope.pageId === here.pageId;
  const input = React.useRef<HTMLTextAreaElement>(null);
  const panel = React.useRef<HTMLElement>(null);
  const historyButton = React.useRef<HTMLButtonElement>(null);
  const busy = chat.running || chat.sending !== null;
  // KW-4: then nothing is asked, and what was answered before can still be read.
  const choices = useMeetingPrefs(orgId).data?.workspace;
  const off = choices?.aiChat === false;
  // KH-7: the workspace may have chosen for everyone; the server holds to that too.
  const fixed = choices?.chatDepth ?? null;
  const [depth, setDepth] = React.useState<ChatDepth>(() => readDepth(window.localStorage));
  const chooseDepth = (to: ChatDepth) => {
    setDepth(to);
    writeDepth(window.localStorage, to);
  };
  const canAsk = online && !off;

  const focusIn = () => {
    // A phone's keyboard waits for a tap: what there is to ask is under it.
    if (!window.matchMedia(PHONE).matches) input.current?.focus();
    if (document.activeElement !== input.current) panel.current?.focus();
  };

  // Focus comes in with the panel and goes back to what opened it.
  React.useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    focusIn();
    return () => before?.focus?.();
  }, []);
  // The input goes, or stops taking words, and would take the focus with it.
  React.useEffect(() => {
    if (!canAsk && (document.activeElement === document.body || document.activeElement === input.current)) panel.current?.focus();
  }, [canAsk]);

  const send = async (words: string, over: ChatScope = scope, fresh = false) => {
    const question = words.trim();
    if (!question || busy || !canAsk) return;
    setHistory(false);
    setText("");
    if (!(await chat.ask(question, over, fixed ?? depth, fresh))) setText((cur) => cur || question);
  };

  const start = (id: string | null) => {
    chat.open(id);
    setChosen(null);
    setHistory(false);
    setTimeout(focusIn, 0);
  };

  // A question asked elsewhere (Ask your meetings) starts a conversation of its own.
  const sendRef = React.useRef(send);
  sendRef.current = send;
  React.useEffect(() => {
    if (!asked) return;
    onAskTaken();
    setChosen(asked.scope);
    if (busy || !canAsk) setText(asked.question);
    else void sendRef.current(asked.question, asked.scope, true);
    // Once for each question: what else it reads is as it was when asked.
  }, [asked]);

  // Following an answer down, unless the member has scrolled up to read.
  const list = React.useRef<HTMLDivElement>(null);
  const stuck = React.useRef(true);
  React.useLayoutEffect(() => {
    if (list.current && stuck.current) list.current.scrollTop = list.current.scrollHeight;
  }, [chat.messages, chat.sending, history]);

  // Said once, when it is over: read aloud word by word it could not be followed.
  const was = React.useRef(false);
  const [said, setSaid] = React.useState("");
  React.useEffect(() => {
    if (was.current && !chat.running) setSaid("The answer is ready.");
    else if (chat.running) setSaid("Looking for an answer.");
    was.current = chat.running;
  }, [chat.running]);

  const onFollow = () => {
    if (window.matchMedia(PHONE).matches) onClose();
  };
  const empty = chat.messages.length === 0 && chat.sending === null && !chat.loading && !chat.broken;

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Chat"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) onClose();
      }}
      className={cn(
        "ask flex flex-col bg-background text-sm outline-none",
        "max-md:fixed max-md:inset-0 max-md:z-50 max-md:animate-rise-in max-md:pb-[env(safe-area-inset-bottom)] max-md:pt-[env(safe-area-inset-top)]",
      )}
    >
      <div className="ask-head flex h-12 shrink-0 items-center gap-0.5 pl-4 pr-2">
        {/* KZ-21: opened from a page it goes back to it; as a place of its own it has the menu. */}
        {!history && pageId === null && openMenu ? (
          <button
            type="button"
            aria-label="Open sidebar"
            className="head-button md:hidden"
            onClick={() => {
              onClose();
              openMenu();
            }}
          >
            <MenuGlyph />
          </button>
        ) : (
          <button type="button" aria-label="Close chat" className="head-button md:hidden" onClick={() => (history ? setHistory(false) : onClose())}>
            <BackGlyph />
          </button>
        )}
        <h2 className="min-w-0 flex-1 truncate font-semibold text-foreground">{history ? "Chats" : chat.chat?.title || <><span className="max-md:hidden">Chat</span><span className="md:hidden">Ask</span></>}</h2>
        <button type="button" aria-label="New chat" title="New chat" className={cn(ICON, "ask-new", chat.messages.length === 0 && "max-md:hidden")} onClick={() => start(null)}>
          <Plus className="h-4 w-4 max-md:hidden" aria-hidden />
          <SquarePen className="h-[22px] w-[22px] md:hidden" aria-hidden />
        </button>
        <button ref={historyButton} type="button" aria-label="Earlier chats" title="Earlier chats" aria-pressed={history} className={cn(ICON, "ask-history", history && "bg-selected text-foreground")} onClick={() => setHistory((on) => !on)}>
          <History className="h-4 w-4" aria-hidden />
        </button>
        <button type="button" aria-label="Close chat" title="Close" className={cn(ICON, "max-md:hidden")} onClick={onClose}>
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <p role="status" className="sr-only">
        {said}
      </p>

      {history ? (
        <ChatHistory orgId={orgId} current={chat.chatId} online={online} onOpen={start} onRemove={chat.remove} onRemoved={() => historyButton.current?.focus()} />
      ) : (
        <>
          <div
            ref={list}
            onScroll={(e) => {
              const el = e.currentTarget;
              stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
            }}
            className="ask-list scrollbar-thin min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-3"
          >
            {empty ? (
              <div className="ask-hero md:hidden">
                <span>
                  <MessageCircle className="h-[30px] w-[30px]" aria-hidden />
                </span>
                <h1>Ask your notes</h1>
                <p>Answers come only from pages you can open, and say which.</p>
              </div>
            ) : null}
            {chat.loading ? <Loading /> : null}
            {chat.broken ? (
              <p className="text-muted-foreground">
                {online ? "Couldn't load this chat." : "This chat isn't on this device. It opens once you're online."}
                {online ? (
                  <button type="button" onClick={() => void chat.reload()} className="ml-1.5 font-medium text-foreground underline underline-offset-2">
                    Try again
                  </button>
                ) : null}
              </p>
            ) : null}
            {chat.messages.map((message, i) =>
              message.role === "user" ? (
                <Question key={message.id} text={textOf(message)} />
              ) : (
                <Answer
                  key={message.id}
                  message={message}
                  slug={workspace.slug}
                  pageId={pageId}
                  onFollow={onFollow}
                  canDecide={online}
                  onDecide={chat.decide}
                  teamspaceName={(id) => teamspaces?.find((t) => t.id === id)?.name ?? null}
                  headingOf={(page, block) => <SourceHeading pageId={page} blockId={block} />}
                  retry={i === chat.messages.length - 1 && chat.messages[i - 1] && !busy && canAsk ? () => void send(textOf(chat.messages[i - 1]!)) : null}
                />
              ),
            )}
            {chat.sending !== null ? <Question text={chat.sending} /> : null}
          </div>
          {empty && canAsk ? (
            <ul className="ask-ideas shrink-0 space-y-1 px-2 pb-2">
              {suggestions(scope, live).map((s) => (
                <li key={s}>
                  <button type="button" onClick={() => void send(s)} className="w-full rounded-[10px] px-2 py-2 text-left text-muted-foreground hover:bg-hover hover:text-foreground touch:min-h-11">
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}

      <form
        hidden={history}
        className="ask-foot shrink-0 px-3 pb-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        {!online ? (
          <p role="status" className="px-1 pb-2 text-[13px] text-muted-foreground">
            You&apos;re offline. You can read earlier chats.
          </p>
        ) : off ? (
          <p role="status" className="px-1 pb-2 text-[13px] text-muted-foreground">
            {CHAT_OFF} You can read earlier chats.
          </p>
        ) : chat.failure ? (
          <p role="alert" className="px-1 pb-2 text-[13px] text-muted-foreground">
            {chat.failure}
          </p>
        ) : null}
        <div className="app-foot-row !items-end">
        <PlaceNav current="ask" waiting={waiting} onPlace={onPlace} className="md:hidden" />
        <span className="w-[54px] shrink-0 md:hidden" aria-hidden />
        <div hidden={off && !chat.running} className="ask-box min-w-0 flex-1 rounded-[14px] border border-input bg-background p-1.5 focus-within:border-ring">
          <div className="ask-tools flex items-center gap-1">
            <ScopePicker orgId={orgId} pageId={pageId} scope={scope} onChange={setChosen} />
            {fixed ? null : <DepthPicker depth={depth} onChange={chooseDepth} />}
            <PromptMenu
              orgId={orgId}
              disabled={!canAsk || busy}
              onRun={(prompt) => {
                const over = promptScope(prompt, pageId);
                setChosen(over);
                void send(prompt.text, over);
              }}
            />
          </div>
          <div className="ask-words flex items-end gap-1.5">
            <textarea
              ref={input}
              rows={1}
              value={text}
              disabled={!canAsk}
              maxLength={CHAT_TEXT_MAX_LENGTH}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // Not the Enter that ends a word in an input method.
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void send(text);
              }}
              placeholder="Ask anything"
              aria-label="Your question"
              className="max-h-40 min-h-8 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[15px] leading-5 outline-none [field-sizing:content] placeholder:text-faint disabled:opacity-50 touch:text-base"
            />
            {chat.running ? (
              <button type="button" aria-label="Stop" title="Stop" onClick={() => void chat.stop()} className="ask-send inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground touch:h-10 touch:w-10">
                <Square className="h-3 w-3 fill-current" aria-hidden />
              </button>
            ) : (
              <button
                type="submit"
                aria-label="Send"
                title="Send"
                disabled={!text.trim() || busy || !canAsk}
                className="ask-send inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40 touch:h-10 touch:w-10"
              >
                <ArrowUp className="h-4 w-4" aria-hidden />
              </button>
            )}
          </div>
        </div>
        </div>
      </form>
    </aside>
  );
}

function Question({ text }: { text: string }) {
  return <p className="ask-question ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-[14px] bg-hover px-3 py-2 text-[15px] leading-[1.5]">{text}</p>;
}

function Loading() {
  return (
    <div className="space-y-2" aria-label="Loading" role="status">
      {[70, 90, 55].map((w) => (
        <div key={w} className="h-3 rounded-sm bg-hover" style={{ width: `${w}%` }} />
      ))}
    </div>
  );
}

/** How long it may think (KH-7). */
function DepthPicker({ depth, onChange }: { depth: ChatDepth; onChange: (depth: ChatDepth) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`How long to think: ${DEPTHS.find((d) => d.value === depth)!.label}`}
        className="mb-0.5 inline-flex h-7 shrink-0 items-center gap-1 rounded-[8px] px-1.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10"
      >
        {DEPTHS.find((d) => d.value === depth)!.label}
        <ChevronDown className="h-3 w-3 shrink-0" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-56">
        {DEPTHS.map((d) => (
          <DropdownMenuItem key={d.value} className="h-auto py-1.5 touch:h-auto touch:py-2" onSelect={() => onChange(d.value)}>
            <span className="min-w-0 flex-1">
              <span className="block">{d.label}</span>
              <span className="block text-xs text-muted-foreground">{d.hint}</span>
            </span>
            {d.value === depth ? <Check aria-label="Chosen" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What it asks over: the page on screen, everything, or a teamspace the member is in. */
function ScopePicker({ orgId, pageId, scope, onChange }: { orgId: string; pageId: string | null; scope: ChatScope; onChange: (scope: ChatScope) => void }) {
  const here = defaultScope(pageId);
  const teamspaces = sidebarTeamspaces(useTeamspaces(orgId).data);
  const options: Array<{ scope: ChatScope; label: React.ReactNode }> = [
    ...(here.kind === "page" ? [{ scope: here, label: "This page" as React.ReactNode }] : []),
    ...(scope.kind === "page" && !sameScope(scope, here) ? [{ scope, label: <PageName orgId={orgId} pageId={scope.pageId} /> }] : []),
    { scope: { kind: "all" }, label: "Everything" },
    ...teamspaces.map((t) => ({ scope: { kind: "teamspace" as const, teamspaceId: t.id }, label: t.name })),
  ];
  const now = options.find((o) => sameScope(o.scope, scope));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="What to ask about"
        className="mb-0.5 inline-flex h-7 max-w-full items-center gap-1 rounded-[8px] px-1.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10"
      >
        <span className="truncate">{now?.label ?? "A teamspace"}</span>
        <ChevronDown className="h-3 w-3 shrink-0" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top">
        {options.map((o, i) => (
          <DropdownMenuItem key={i} onSelect={() => onChange(o.scope)}>
            <span className="min-w-0 flex-1 truncate">{o.label}</span>
            {o === now ? <Check aria-label="Chosen" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PageName({ orgId, pageId }: { orgId: string; pageId: string }) {
  const page = usePage(orgId, pageId);
  return page.isError ? "A page" : page.data ? page.data.page.title || "Untitled" : "…";
}

function ChatHistory({ orgId, current, online, onOpen, onRemove, onRemoved }: { orgId: string; current: string | null; online: boolean; onOpen: (id: string) => void; onRemove: (id: string) => Promise<void>; onRemoved: () => void }) {
  const chats = useChats(orgId, true);
  const { toast } = useToast();
  const [removing, setRemoving] = React.useState<PublicChat | null>(null);
  const all = chats.data?.pages.flatMap((p) => p.chats) ?? [];
  return (
    <div className="ask-chats scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      {chats.isPending && online ? (
        <div className="px-2 py-2">
          <Loading />
        </div>
      ) : null}
      {!chats.data && (chats.isError || !online) ? <p className="px-2 py-2 text-muted-foreground">{online ? "Couldn't load your chats." : "Your chats aren't on this device."}</p> : null}
      {chats.data && all.length === 0 ? <p className="px-2 py-2 text-muted-foreground">No chats yet</p> : null}
      <ul>
        {all.map((c) => (
          <li key={c.id} className="group flex items-center rounded-[8px] hover:bg-hover">
            <button type="button" aria-current={c.id === current ? "true" : undefined} onClick={() => onOpen(c.id)} className="flex h-9 min-w-0 flex-1 items-center gap-2 px-2 text-left touch:h-11">
              <span className={cn("min-w-0 flex-1 truncate", c.id === current && "font-semibold")}>{c.title || "New chat"}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{formatAgo(c.updatedAt)}</span>
            </button>
            <button type="button" aria-label={`Delete ${c.title || "New chat"}`} disabled={!online} onClick={() => setRemoving(c)} className={cn(ICON, "opacity-0 focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100")}>
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {chats.hasNextPage && online ? (
        <Button variant="secondary" className="ml-2 mt-2" loading={chats.isFetchingNextPage} onClick={() => void chats.fetchNextPage()}>
          Show more
        </Button>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={`Delete “${removing?.title || "New chat"}”?`}
        description="It can't be brought back."
        confirmLabel="Delete"
        onConfirm={async () => {
          try {
            if (removing) await onRemove(removing.id);
            // Its row is gone, and the focus would go with it.
            setTimeout(onRemoved, 0);
          } catch {
            toast("Couldn't delete that chat. Try again.");
          }
        }}
      />
    </div>
  );
}
