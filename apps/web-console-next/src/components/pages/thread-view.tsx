"use client";

// One comment thread and the new-comment field (keeper-collab KC-7), shared by
// the popover beside a block and the comments panel. No editor imports, so
// the page screen can show it without loading BlockNote.

import * as React from "react";
import { Check, RotateCcw, Trash2 } from "lucide-react";
import type { PublicCommentThread } from "@saas/contracts/pages";
import { bodyParts } from "@/lib/comments";
import { formatAgo } from "@/lib/relative-time";
import { useCommentActions } from "@/lib/use-comments";

/** One thread: its comments, Resolve or Reopen, and a reply field. */
export function ThreadView({
  orgId,
  pageId,
  thread,
  people,
  me,
  canComment,
}: {
  orgId: string;
  pageId: string;
  thread: PublicCommentThread;
  people: ReadonlyMap<string, string>;
  me: string | null;
  canComment: boolean;
}) {
  const { add, resolve, remove } = useCommentActions(orgId, pageId);
  const [reply, setReply] = React.useState("");
  const resolved = thread.resolvedAt !== null;
  const send = async () => {
    const body = reply.trim();
    if (!body) return;
    await add.mutateAsync({ blockId: thread.blockId, threadId: thread.id, body });
    setReply("");
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{resolved ? "Resolved" : "Open"}</span>
        {canComment ? (
          <button
            type="button"
            onClick={() => resolve.mutate({ threadId: thread.id, resolved: !resolved })}
            className="inline-flex h-7 items-center gap-1 rounded-[4px] px-1.5 text-xs text-muted-foreground hover:bg-hover hover:text-foreground"
          >
            {resolved ? <RotateCcw className="h-3.5 w-3.5" aria-hidden /> : <Check className="h-3.5 w-3.5" aria-hidden />}
            {resolved ? "Reopen" : "Resolve"}
          </button>
        ) : null}
      </div>
      <ul className="space-y-2">
        {thread.comments.map((c) => (
          <li key={c.id} className="group text-sm">
            <div className="flex items-baseline gap-2">
              <span className="font-medium text-foreground">
                {c.authorType === "agent" ? "Agent" : (people.get(c.author) ?? "Someone")}
              </span>
              <span className="text-xs text-faint">{formatAgo(c.createdAt)}</span>
              {c.author === me && !c.deleted ? (
                <button
                  type="button"
                  aria-label="Delete comment"
                  onClick={() => remove.mutate(c.id)}
                  className="ml-auto hidden h-6 w-6 items-center justify-center rounded-[4px] text-faint hover:bg-hover hover:text-foreground group-hover:inline-flex group-focus-within:inline-flex"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </button>
              ) : null}
            </div>
            {c.deleted ? (
              <p className="text-faint">Comment deleted</p>
            ) : (
              <p className="whitespace-pre-wrap break-words text-foreground">
                {bodyParts(c.body, people).map((part, i) =>
                  part.kind === "text" ? (
                    <React.Fragment key={i}>{part.text}</React.Fragment>
                  ) : part.kind === "person" ? (
                    <span key={i} className="text-accent-foreground">@{part.name}</span>
                  ) : (
                    <span key={i} className="underline">a page</span>
                  ),
                )}
              </p>
            )}
          </li>
        ))}
      </ul>
      {thread.commentCount > thread.comments.length ? (
        <p className="text-xs text-faint">{thread.commentCount - thread.comments.length} more not shown</p>
      ) : null}
      {canComment && !resolved ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className="flex items-end gap-2"
        >
          <textarea
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void send();
              }
            }}
            rows={1}
            maxLength={4000}
            placeholder="Reply"
            aria-label="Reply"
            className="min-h-8 flex-1 resize-none rounded-[4px] border border-border bg-background px-2 py-1.5 text-sm text-foreground placeholder:text-faint focus:border-primary focus:outline-none"
          />
          <button
            type="submit"
            disabled={!reply.trim() || add.isPending}
            className="h-8 rounded-[4px] bg-primary px-2.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
          >
            Reply
          </button>
        </form>
      ) : null}
    </div>
  );
}

/** A new thread's first comment. */
export function NewCommentField({
  orgId,
  pageId,
  blockId,
  onDone,
}: {
  orgId: string;
  pageId: string;
  blockId: string;
  onDone: () => void;
}) {
  const { add } = useCommentActions(orgId, pageId);
  const [body, setBody] = React.useState("");
  const send = async () => {
    const text = body.trim();
    if (!text) return;
    await add.mutateAsync({ blockId, body: text });
    setBody("");
    onDone();
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      className="space-y-2"
    >
      <textarea
        autoFocus
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send();
          }
        }}
        rows={2}
        maxLength={4000}
        placeholder="Add a comment"
        aria-label="Add a comment"
        className="w-full resize-none rounded-[4px] border border-border bg-background px-2 py-1.5 text-sm text-foreground placeholder:text-faint focus:border-primary focus:outline-none"
      />
      <div className="flex justify-end">
        <button
          type="submit"
          disabled={!body.trim() || add.isPending}
          className="h-8 rounded-[4px] bg-primary px-2.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
        >
          Comment
        </button>
      </div>
    </form>
  );
}

