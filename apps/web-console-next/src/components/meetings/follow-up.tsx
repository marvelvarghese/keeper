"use client";

// KX-2: "Draft follow-up". Opened on a page with no draft, it writes one; the
// member changes it, then copies it or opens it in their mail app. Who to send
// it to is theirs to put in: people of the invite are offered, never added.

import * as React from "react";
import { Copy, Mail, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FOLLOW_UP_ERROR_CODES, FOLLOW_UP_LIMITS, type FollowUpDraft, type FollowUpSuggestion, type GetFollowUpResponse, type UpdateFollowUpRequest } from "@saas/contracts/follow-ups";
import type { PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { addPeople, mailtoLink, readAddresses, signature, stillToSuggest } from "@/lib/meetings/follow-up";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

const SAVE_MS = 800;

function codeOf(err: unknown): string | undefined {
  return (err as { code?: string } | null)?.code;
}

export function FollowUpDialog({ page, open, onOpenChange }: { page: PublicPage; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[560px]" aria-describedby={undefined}>
        <DialogTitle>Follow-up</DialogTitle>
        <FollowUp page={page} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function FollowUp({ page, onClose }: { page: PublicPage; onClose: () => void }) {
  const { workspace, user } = useFrame();
  const { client } = useSession();
  const qc = useQueryClient();
  const orgId = workspace.id;
  const key = qk.followUp(orgId, page.id);
  const q = useQuery<GetFollowUpResponse>({ queryKey: key, queryFn: () => client.followUps.get(orgId, page.id), staleTime: 0, gcTime: 0, retry: 1, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const [writing, setWriting] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);

  const write = React.useCallback(
    async (plain = false) => {
      setWriting(true);
      setProblem(null);
      try {
        const name = signature(user?.displayName);
        const { draft } = await client.followUps.create(orgId, { pageId: page.id, ...(name ? { name } : {}), ...(plain ? { plain } : {}) });
        qc.setQueryData<GetFollowUpResponse>(key, (was) => ({ suggestions: was?.suggestions ?? [], draft }));
      } catch (err) {
        setProblem(codeOf(err) ?? "failed");
      } finally {
        setWriting(false);
      }
    },
    // `key` is made of these two.
    [client, orgId, page.id, qc, user?.displayName],
  );

  // The first time, opening it is asking for it.
  const asked = React.useRef(false);
  const none = q.isFetchedAfterMount && q.data?.draft === null;
  React.useEffect(() => {
    if (!none || asked.current) return;
    asked.current = true;
    void write();
  }, [none, write]);

  if (q.isError) {
    return (
      <Trouble text="Couldn't load the follow-up.">
        <Button variant="secondary" onClick={() => void q.refetch()}>
          Try again
        </Button>
      </Trouble>
    );
  }
  if (problem === FOLLOW_UP_ERROR_CODES.NOTHING_TO_WRITE_FROM) return <Trouble text="This page has no notes to write from yet." />;
  if (problem) {
    return (
      <Trouble text={problem === "rate_limited" ? "That was a lot of drafts. Try again in a minute." : "Couldn't write the follow-up."}>
        <Button variant="secondary" onClick={() => void write()}>
          Try again
        </Button>
        {problem === FOLLOW_UP_ERROR_CODES.FOLLOW_UP_FAILED ? (
          <Button variant="quiet" onClick={() => void write(true)}>
            Use the notes as they are
          </Button>
        ) : null}
        {q.data?.draft ? (
          <Button variant="quiet" onClick={() => setProblem(null)}>
            Keep the draft I had
          </Button>
        ) : null}
      </Trouble>
    );
  }
  if (writing || !q.isFetchedAfterMount || !q.data?.draft) {
    return (
      <div role="status" aria-busy className="space-y-3 pb-1">
        <p className={cn("text-sm text-muted-foreground", !writing && "sr-only")}>{writing ? "Writing…" : "Loading"}</p>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }
  return <Editor key={q.data.draft.id} page={page} draft={q.data.draft} suggestions={q.data.suggestions} onAgain={() => void write()} onClose={onClose} />;
}

function Trouble({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="space-y-3 pb-1">
      <p role="alert" className="text-sm text-muted-foreground">
        {text}
      </p>
      {children ? <div className="flex flex-wrap gap-2">{children}</div> : null}
    </div>
  );
}

function Editor({ page, draft, suggestions, onAgain, onClose }: { page: PublicPage; draft: FollowUpDraft; suggestions: readonly FollowUpSuggestion[]; onAgain: () => void; onClose: () => void }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const orgId = workspace.id;
  const id = React.useId();
  const [to, setTo] = React.useState<string[]>(draft.to);
  const [typed, setTyped] = React.useState("");
  const [typedWrong, setTypedWrong] = React.useState(false);
  const [subject, setSubject] = React.useState(draft.subject);
  const [body, setBody] = React.useState(draft.body);
  const [changed, setChanged] = React.useState(draft.updatedAt !== draft.createdAt);
  const [asking, setAsking] = React.useState<"again" | "delete" | null>(null);

  // Saved a moment after the last change, one save at a time, and on closing.
  const waiting = React.useRef<UpdateFollowUpRequest>({});
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saving = React.useRef<Promise<boolean>>(Promise.resolve(true));
  const gone = React.useRef(false);
  const [unsaved, setUnsaved] = React.useState(false);
  const flush = React.useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    saving.current = saving.current.then(async () => {
      const change = waiting.current;
      if (gone.current || Object.keys(change).length === 0) return true;
      waiting.current = {};
      try {
        const { draft: saved } = await client.followUps.update(orgId, draft.id, change);
        // Shown again if writing another one fails.
        qc.setQueryData<GetFollowUpResponse>(qk.followUp(orgId, page.id), (was) => (was?.draft?.id === saved.id ? { ...was, draft: saved } : was));
        setUnsaved(false);
        return true;
      } catch {
        // What was typed since stands over what did not get there.
        waiting.current = { ...change, ...waiting.current };
        setUnsaved(true);
        return false;
      }
    });
    return saving.current;
  }, [client, draft.id, orgId, page.id, qc]);
  const save = (change: UpdateFollowUpRequest) => {
    waiting.current = { ...waiting.current, ...change };
    setChanged(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_MS);
  };
  React.useEffect(() => () => void flush(), [flush]);

  const put = (people: string[]) => {
    setTo(people);
    save({ to: people });
  };
  /** What is in the field becomes people; what is no address stays to be put right. */
  const take = (text: string): string[] => {
    const { addresses, rest } = readAddresses(text);
    setTyped(rest);
    setTypedWrong(rest !== "");
    const people = addPeople(to, addresses);
    if (people.length > to.length) put(people);
    return people;
  };
  // Leaving the field adds a line above, and a button that moves while it is
  // pressed is not pressed: so a press leaves the field where it is.
  const stay = (e: React.MouseEvent) => {
    if ((e.target as Element).closest("button, a")) e.preventDefault();
  };
  const offered = stillToSuggest(suggestions, to);
  const notesUrl = `${window.location.origin}${pagePath(workspace.slug, page.id)}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(body);
      toast("Follow-up copied");
    } catch {
      toast("Couldn't copy the follow-up");
    }
  };
  const remove = async () => {
    gone.current = true;
    try {
      await client.followUps.delete(orgId, draft.id);
      onClose();
    } catch {
      gone.current = false;
      toast("Couldn't delete the follow-up");
    }
  };

  return (
    <div className="min-w-0 space-y-3">
      <div>
        <Label htmlFor={`${id}-to`} className="mb-1">To</Label>
        {to.length > 0 ? (
          <ul aria-label="Recipients" className="mb-1.5 flex flex-wrap gap-1.5">
            {to.map((a) => (
              <li key={a} className="inline-flex max-w-full items-center gap-0.5 rounded-sm bg-selected pl-2 text-sm">
                <span className="truncate">{a}</span>
                <button
                  type="button"
                  aria-label={`Remove ${a}`}
                  onClick={() => put(to.filter((x) => x !== a))}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10 touch:w-10"
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <Input
          id={`${id}-to`}
          type="text"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="name@example.com"
          value={typed}
          aria-invalid={typedWrong}
          aria-describedby={typedWrong ? `${id}-wrong` : undefined}
          onChange={(e) => {
            setTypedWrong(false);
            if (/[,;\n]\s*$/.test(e.target.value)) take(e.target.value);
            else setTyped(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            take(typed);
          }}
          onBlur={() => take(typed)}
        />
        {typedWrong ? (
          <p id={`${id}-wrong`} role="alert" className="mt-1 text-sm text-destructive">
            That isn&apos;t an email address.
          </p>
        ) : null}
        {offered.length > 0 ? (
          <div role="group" aria-label="Invited" onMouseDown={stay} className="mt-1.5 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
            {offered.map((s) => (
              <Button key={s.email} size="sm" variant="secondary" className="max-w-full" title={s.email} aria-label={`Add ${s.name ? `${s.name}, ` : ""}${s.email}`} onClick={() => put(addPeople(take(typed), [s.email]))}>
                <Plus aria-hidden />
                <span className="truncate">{s.name ?? s.email}</span>
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      <div>
        <Label htmlFor={`${id}-subject`} className="mb-1">Subject</Label>
        <Input
          id={`${id}-subject`}
          value={subject}
          maxLength={FOLLOW_UP_LIMITS.subject}
          onChange={(e) => {
            setSubject(e.target.value);
            save({ subject: e.target.value });
          }}
        />
      </div>
      <div>
        <Label htmlFor={`${id}-body`} className="mb-1">Message</Label>
        <textarea
          id={`${id}-body`}
          value={body}
          rows={12}
          maxLength={FOLLOW_UP_LIMITS.body}
          onChange={(e) => {
            setBody(e.target.value);
            save({ body: e.target.value });
          }}
          className="block w-full resize-y rounded-sm border border-input bg-transparent px-2.5 py-2 text-base leading-normal text-foreground focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35 md:text-sm"
        />
      </div>
      {unsaved ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          Your changes aren&apos;t saved.
          <Button size="sm" variant="secondary" onClick={() => void flush()}>
            Save again
          </Button>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2" onMouseDown={stay}>
        <Button variant="quiet" onClick={() => (changed ? setAsking("again") : onAgain())}>
          <RotateCcw aria-hidden />
          Write again
        </Button>
        <Button size="icon" variant="quiet" aria-label="Delete the follow-up" onClick={() => setAsking("delete")}>
          <Trash2 aria-hidden />
        </Button>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => void copy()}>
            <Copy aria-hidden />
            Copy
          </Button>
          <Button asChild>
            <a
              href={mailtoLink({ to, subject, body }, notesUrl)}
              onClick={(e) => {
                // With what is still in the field.
                e.currentTarget.href = mailtoLink({ to: take(typed), subject, body }, notesUrl);
              }}
            >
              <Mail aria-hidden />
              Open in mail app
            </a>
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={asking === "again"}
        onOpenChange={(next) => (next ? undefined : setAsking(null))}
        title="Write it again?"
        description="Your changes to the subject and the message are replaced."
        confirmLabel="Write again"
        onConfirm={async () => {
          // The people put in are kept, so they have to be there first.
          await flush();
          gone.current = true;
          onAgain();
        }}
      />
      <ConfirmDialog open={asking === "delete"} onOpenChange={(next) => (next ? undefined : setAsking(null))} title="Delete this follow-up?" confirmLabel="Delete" onConfirm={remove} />
    </div>
  );
}
