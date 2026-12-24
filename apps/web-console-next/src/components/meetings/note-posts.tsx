"use client";

// KX-6: which Slack channel meeting notes are posted to when they are ready,
// and what became of the last ones. In a teamspace's settings for its
// meetings, and in a dialog for a member's own recurring meeting.

import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { NotePostScope, NotePostsResponse } from "@saas/contracts/note-posts";
import { useFrame } from "@/components/app/frame-context";
import { Field } from "@/components/settings/field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { notePostText, pausedText, scopeKey } from "@/lib/meetings/note-posts";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useSlackChannels } from "@/lib/use-slack-channels";

/** The value for no channel: the select takes no empty one. */
const NONE = "none";

export function NotePosts({ scope, onOpen }: { scope: NotePostScope; onOpen: () => void }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const orgId = workspace.id;
  const key = qk.notePosts(orgId, scopeKey(scope));
  const q = useQuery<NotePostsResponse>({ queryKey: key, queryFn: () => client.slack.notes(orgId, scope), staleTime: 15_000, retry: 1 });
  const channelsQ = useSlackChannels(orgId);
  const [busy, setBusy] = React.useState(false);
  const hintId = React.useId();
  const channels = channelsQ.data ?? [];
  const own = "series" in scope;

  if (q.isError) {
    // Someone who can only read a teamspace is not told of this.
    return own ? (
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted-foreground">Couldn&apos;t load where its notes go.</p>
        <Button size="sm" variant="secondary" onClick={() => void q.refetch()}>
          Try again
        </Button>
      </div>
    ) : null;
  }
  if (!q.data) return own ? <Skeleton className="h-9 w-full" /> : null;
  const { destinationId, canEdit, paused, posts } = q.data;
  if (!canEdit && !destinationId) return null;
  const chosen = channels.find((c) => c.id === destinationId);

  const choose = async (next: string | null) => {
    setBusy(true);
    try {
      qc.setQueryData(key, await client.slack.postNotes(orgId, scope, next));
    } catch {
      toast("Couldn't save the change");
      void q.refetch();
    } finally {
      setBusy(false);
    }
  };
  const missing = destinationId && !chosen ? (channelsQ.data ? "A removed channel" : channelsQ.isError ? "A channel" : "Loading…") : null;

  return (
    <Field label="Post notes to Slack">
      {canEdit ? (
        <Select value={destinationId ?? NONE} disabled={busy} onValueChange={(v) => void choose(v === NONE ? null : v)}>
          <SelectTrigger aria-label="Slack channel for meeting notes" aria-describedby={hintId} className="max-w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>Don&apos;t post them</SelectItem>
            {missing ? <SelectItem value={destinationId!}>{missing}</SelectItem> : null}
            {channels.map((c) => (
              <SelectItem key={c.id} value={c.id} disabled={!c.enabled && c.id !== destinationId}>
                {c.enabled ? c.name : `${c.name} (off)`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <p className="text-sm">{chosen?.name ?? missing}</p>
      )}
      {paused && destinationId ? (
        <div role="status" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-hover px-3 py-2 text-sm">
          <span className="min-w-0 flex-1 basis-52 [overflow-wrap:anywhere]">{pausedText(paused, chosen?.name ?? "the channel")}</span>
          {canEdit ? (
            <Button size="sm" variant="secondary" loading={busy} onClick={() => void choose(destinationId)}>
              Keep posting
            </Button>
          ) : null}
        </div>
      ) : null}
      <p id={hintId} className="mt-1.5 text-xs text-muted-foreground">
        {channelsQ.isError
          ? "Couldn't load the channels."
          : channelsQ.data && channels.length === 0
            ? "An owner or admin adds channels in Settings → Integrations."
            : "The title, up to five points and a link, once the notes are ready. Everyone in the channel sees them. Never the transcript, and never a restricted page."}
      </p>
      {posts.length > 0 ? (
        <ul aria-label="Latest posts" className="mt-3 max-h-52 space-y-1.5 overflow-y-auto">
          {posts.map((p) => (
            <li key={p.id} className="text-sm">
              <span className="flex flex-wrap items-baseline gap-x-2">
                {p.pageId ? (
                  <Link href={pagePath(workspace.slug, p.pageId)} onClick={onOpen} className="min-w-0 truncate underline decoration-input underline-offset-[3px] hover:decoration-foreground">
                    {p.title?.trim() || "Untitled"}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">A page you can&apos;t open</span>
                )}
                <time dateTime={p.createdAt} className="text-xs text-muted-foreground">
                  {new Date(p.finishedAt ?? p.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                </time>
              </span>
              <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{notePostText(p)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Field>
  );
}

/** A member's own recurring meeting: from its "…" menu. */
export function NotePostsDialog({ series, open, onOpenChange }: { series: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[440px] grid-cols-[minmax(0,1fr)]">
        <DialogTitle className="pr-8">Post this recurring meeting&apos;s notes</DialogTitle>
        <DialogDescription>Each time you make notes for one of these meetings, Keeper posts them. Only from pages you made.</DialogDescription>
        <NotePosts scope={{ series }} onOpen={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
