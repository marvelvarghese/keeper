"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, Bot, CheckCheck, FileText, X } from "lucide-react";
import type { PublicInboxItem } from "@saas/contracts/pages";
import { cn } from "@/lib/cn";
import { formatAgo } from "@/lib/relative-time";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { blockHash, useInbox } from "@/lib/use-inbox";
import { useMembers } from "@/lib/use-members";
import { Letter } from "@/components/phone/letter";
import { ScreenOver } from "@/components/phone/screen-over";
import { usePhone } from "@/components/phone/use-phone";
import { useFrame } from "./frame-context";

const TABS = [
  { id: "unread", label: "Unread" },
  { id: "all", label: "All" },
  { id: "archived", label: "Archived" },
] as const;

function line(item: PublicInboxItem, who: string): string {
  const page = item.pageTitle || "Untitled";
  if (item.kind === "mention") return `${who} mentioned you in ${page}`;
  if (item.kind === "comment") return `${who} mentioned you in a comment on ${page}`;
  // KB-7: a reminder you set.
  if (item.kind === "reminder") return `Reminder: ${page}`;
  // KU-4: a database automation; its message is the line below.
  if (item.kind === "automation") return `Update on ${page}`;
  // KG-34: the notes of a meeting you recorded.
  if (item.kind === "notes") return `Notes are ready: ${page}`;
  return `${who} replied in ${page}`;
}

/** The same words on a phone, where who and what stand out (KZ-21). */
function says(item: PublicInboxItem, who: string): React.ReactNode {
  const page = item.pageTitle || "Untitled";
  const words = line(item, who);
  const from = words.startsWith(who) ? who : "";
  return (
    <>
      {from ? <b>{from}</b> : null}
      {words.slice(from.length, words.length - page.length)}
      <b>{page}</b>
    </>
  );
}

/**
 * Keeper's inbox (KC-9, design §7): a panel beside the sidebar, full screen on
 * a phone. One line per item, unread in full text colour; choosing one opens
 * the page at the block (its thread, for a comment) and marks it read.
 */
export function InboxPanel({ onClose }: { onClose: () => void }) {
  const { workspace, openMenu } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const [tab, setTab] = React.useState<(typeof TABS)[number]["id"]>("unread");
  const inbox = useInbox(workspace.id, tab);
  const members = useMembers(workspace.id);
  const names = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members.data ?? []) map.set(m.subjectId, m.displayName?.trim() || m.email || "Someone");
    return map;
  }, [members.data]);
  const refresh = () => qc.invalidateQueries({ queryKey: ["inbox", workspace.id] });

  const open = async (item: PublicInboxItem) => {
    onClose();
    router.push(pagePath(workspace.slug, item.pageId) + blockHash(item.blockId, item.kind === "comment" || item.kind === "reply"));
    if (!item.readAt) {
      await client.pages.updateInboxItem(workspace.id, item.id, { read: true }).catch(() => undefined);
      void refresh();
    }
  };

  const closeRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => closeRef.current?.focus(), []);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const items = inbox.data?.items ?? [];
  const phone = usePhone();
  const nothing = tab === "unread" ? "You're all caught up." : tab === "archived" ? "Nothing archived." : "Nothing here yet.";
  const archive = (item: PublicInboxItem) => void client.pages.updateInboxItem(workspace.id, item.id, { archived: true }).then(refresh);
  const readAll = () => void client.pages.readAllInbox(workspace.id).then(refresh);
  if (phone) {
    return (
      <>
        {createPortal(
          <div role="dialog" aria-label="Inbox" className="screen-over">
            <ScreenOver
              title="Inbox"
              backRef={closeRef}
              menu={openMenu !== undefined}
              onBack={() => {
                onClose();
                openMenu?.();
              }}
              tools={
                tab === "unread" && items.length > 0 ? (
                  <button type="button" aria-label="Mark all read" className="head-button" onClick={readAll}>
                    <CheckCheck aria-hidden />
                  </button>
                ) : undefined
              }
            >
              <h2 className="phone-title">Inbox</h2>
              <div role="tablist" aria-label="Inbox" className="phone-chips">
                {TABS.map((t) => (
                  <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
                    {t.label}
                  </button>
                ))}
              </div>
              {inbox.isPending ? <p className="phone-none">Loading…</p> : null}
              {inbox.isError ? <p className="phone-none">Couldn&apos;t load the inbox.</p> : null}
              {inbox.isSuccess && items.length === 0 ? <p className="phone-none">{nothing}</p> : null}
              <ul>
                {items.map((item) => {
                  const who = item.actorType === "agent" ? "An agent" : (names.get(item.actor) ?? "Someone");
                  return (
                    <li key={item.id} className="inbox-row">
                      <button type="button" onClick={() => void open(item)}>
                        <Letter name={who} size={38} />
                        <span className="inbox-words">
                          <span>{says(item, who)}</span>
                          {item.snippet ? <i>{item.snippet}</i> : null}
                        </span>
                        <small>
                          {formatAgo(item.createdAt).replace(" ago", "")}
                          {!item.readAt ? <em aria-label="Unread" /> : null}
                        </small>
                      </button>
                      {tab !== "archived" ? (
                        <button type="button" aria-label="Archive" className="inbox-archive" onClick={() => archive(item)}>
                          <Archive aria-hidden />
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </ScreenOver>
          </div>,
          document.body,
        )}
      </>
    );
  }
  return (
    <>
      {createPortal(
    <div
      role="dialog"
      aria-label="Inbox"
      className={cn(
        "fixed z-50 flex flex-col border-border bg-popover text-sm shadow-float",
        "bottom-2 left-[272px] top-2 w-[380px] rounded-[10px] border",
      )}
    >
      <div className="flex h-12 shrink-0 items-center justify-between px-3">
        <h2 className="font-semibold text-foreground">Inbox</h2>
        <div className="flex items-center gap-1">
          {tab === "unread" && items.length > 0 ? (
            <button
              type="button"
              onClick={readAll}
              className="h-8 rounded-[6px] px-2 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
            >
              Mark all read
            </button>
          ) : null}
          <button
            ref={closeRef}
            type="button"
            aria-label="Close inbox"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10 touch:w-10"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>
      <div role="tablist" aria-label="Inbox" className="flex gap-1 px-3 pb-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              "h-7 rounded-full px-2.5 text-xs font-medium",
              tab === t.id ? "bg-selected text-foreground" : "text-muted-foreground hover:bg-hover",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {inbox.isPending ? <li className="px-2 py-2 text-faint">Loading…</li> : null}
        {inbox.isError ? <li className="px-2 py-2 text-faint">Couldn&apos;t load the inbox.</li> : null}
        {inbox.isSuccess && items.length === 0 ? (
          <li className="px-2 py-6 text-center text-faint">
            {nothing}
          </li>
        ) : null}
        {items.map((item) => {
          const who = item.actorType === "agent" ? "An agent" : (names.get(item.actor) ?? "Someone");
          return (
            <li key={item.id} className="group relative">
              <button
                type="button"
                onClick={() => void open(item)}
                className="flex w-full gap-2.5 rounded-[8px] px-2 py-2 text-left hover:bg-hover touch:min-h-11"
              >
                <span className="mt-0.5 shrink-0 text-faint" aria-hidden>
                  {item.actorType === "agent" ? <Bot className="h-4 w-4" /> : item.pageIcon ? item.pageIcon : <FileText className="h-4 w-4" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={cn("block", item.readAt ? "text-muted-foreground" : "font-medium text-foreground")}>
                    {line(item, who)}
                  </span>
                  {item.snippet ? <span className="block truncate text-xs text-faint">{item.snippet}</span> : null}
                  <span className="block text-xs text-faint">{formatAgo(item.createdAt)}</span>
                </span>
                {!item.readAt ? <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="Unread" /> : null}
              </button>
              {tab !== "archived" ? (
                <button
                  type="button"
                  aria-label="Archive"
                  onClick={() => archive(item)}
                  className="absolute right-2 top-2 hidden h-7 w-7 items-center justify-center rounded-[6px] text-faint hover:bg-selected hover:text-foreground group-hover:inline-flex group-focus-within:inline-flex"
                >
                  <Archive className="h-3.5 w-3.5" aria-hidden />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>,
    document.body,
      )}
    </>
  );
}
