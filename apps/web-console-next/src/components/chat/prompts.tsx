"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BookmarkPlus, Plus } from "lucide-react";
import { CHAT_PROMPT_NAME_MAX_LENGTH, type ChatPromptScope, type PublicChatPrompt } from "@saas/contracts/chat";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { copyOf, draftProblem, mayChange, promptFailure, promptGroups, type PromptDraft } from "@/lib/chat/prompts";
import { cn } from "@/lib/cn";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { useChatPrompts } from "./use-prompts";

/** The menu above the input: one click asks it. */
export function PromptMenu({ orgId, disabled, onRun }: { orgId: string; disabled: boolean; onRun: (prompt: PublicChatPrompt) => void }) {
  const [open, setOpen] = React.useState(false);
  const [managing, setManaging] = React.useState(false);
  const prompts = useChatPrompts(orgId, open || managing);
  const groups = promptGroups(prompts.data?.prompts ?? []);
  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          disabled={disabled}
          className="mb-0.5 ml-auto inline-flex h-7 shrink-0 items-center rounded-[8px] px-1.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-40 touch:h-10"
        >
          Prompts
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" className="max-h-[min(420px,60dvh)] w-64 overflow-y-auto">
          {groups.length === 0 ? <p className="px-2 py-1.5 text-sm text-muted-foreground">{prompts.isError ? "Couldn't load the prompts." : "Loading…"}</p> : null}
          {groups.map((group) => (
            <React.Fragment key={group.label}>
              <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
              {group.prompts.map((p) => (
                <DropdownMenuItem key={p.id} onSelect={() => onRun(p)}>
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                </DropdownMenuItem>
              ))}
            </React.Fragment>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setManaging(true)}>
            <BookmarkPlus aria-hidden />
            Manage prompts
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <PromptsDialog orgId={orgId} open={managing} onClose={() => setManaging(false)} />
    </>
  );
}

type Editing = { id: string | null; draft: PromptDraft; own: boolean };
const NEW: PromptDraft = { name: "", text: "", scope: "page", shared: false };

function PromptsDialog({ orgId, open, onClose }: { orgId: string; open: boolean; onClose: () => void }) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const prompts = useChatPrompts(orgId, open);
  const [editing, setEditing] = React.useState<Editing | null>(null);
  const [deleting, setDeleting] = React.useState<PublicChatPrompt | null>(null);
  const canShare = prompts.data?.canShare === true;
  const refresh = () => qc.invalidateQueries({ queryKey: qk.chatPrompts(orgId) });
  const close = () => {
    setEditing(null);
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(on) => (on ? undefined : close())}>
      {/* The panel under it closes on Escape too. */}
      <DialogContent className="w-[min(560px,calc(100vw-24px))] max-w-none grid-cols-[minmax(0,1fr)]" onKeyDown={(e) => e.stopPropagation()}>
        {editing ? (
          <PromptForm
            key={editing.id ?? "new"}
            editing={editing}
            canShare={canShare}
            onCancel={() => setEditing(null)}
            onSave={async (draft) => {
              const { name, text, scope } = draft;
              try {
                if (editing.id) await client.chats.prompts.update(orgId, editing.id, { name, text, scope });
                else await client.chats.prompts.create(orgId, { name, text, scope, ...(draft.shared ? { shared: true } : {}) });
              } catch (err) {
                return promptFailure(err, "save");
              }
              await refresh();
              setEditing(null);
              return null;
            }}
          />
        ) : (
          <>
            <div className="flex items-start justify-between gap-3 pr-8">
              <div className="space-y-1">
                <DialogTitle className="text-base font-semibold">Prompts</DialogTitle>
                <DialogDescription>Questions to ask again with one click, here or from a page&apos;s / menu.</DialogDescription>
              </div>
              <Button size="sm" variant="secondary" onClick={() => setEditing({ id: null, draft: NEW, own: true })}>
                <Plus aria-hidden />
                New
              </Button>
            </div>
            {prompts.isError ? <p className="text-sm text-muted-foreground">Couldn&apos;t load the prompts.</p> : null}
            {promptGroups(prompts.data?.prompts ?? []).map((group) => (
              <section key={group.label} aria-label={group.label}>
                <h3 className="text-xs font-medium text-muted-foreground">{group.label}</h3>
                <ul className="mt-1 divide-y divide-border/70 border-y border-border/70">
                  {group.prompts.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                      <div className="min-w-0 flex-1 basis-48">
                        <p className="truncate font-medium">{p.name}</p>
                        <p className="truncate text-xs text-muted-foreground">{p.text}</p>
                      </div>
                      <div className="flex shrink-0 gap-1">
                        {mayChange(p, canShare) ? (
                          <Button size="sm" variant="quiet" aria-label={`Edit ${p.name}`} onClick={() => setEditing({ id: p.id, draft: { name: p.name, text: p.text, scope: p.scope, shared: p.kind === "workspace" }, own: p.kind === "own" })}>
                            Edit
                          </Button>
                        ) : null}
                        <Button size="sm" variant="quiet" aria-label={`Copy ${p.name}`} onClick={() => setEditing({ id: null, draft: copyOf(p), own: true })}>
                          Copy
                        </Button>
                        {mayChange(p, canShare) ? (
                          <Button size="sm" variant="quiet" aria-label={`Delete ${p.name}`} className="text-muted-foreground hover:text-destructive-strong" onClick={() => setDeleting(p)}>
                            Delete
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </>
        )}
        <ConfirmDialog
          open={deleting !== null}
          onOpenChange={(on) => {
            if (!on) setDeleting(null);
          }}
          title={`Delete “${deleting?.name ?? ""}”?`}
          {...(deleting?.kind === "workspace" ? { description: "It goes for everyone in the workspace." } : {})}
          confirmLabel="Delete"
          onConfirm={async () => {
            try {
              if (deleting) await client.chats.prompts.delete(orgId, deleting.id);
              await refresh();
            } catch (err) {
              toast(promptFailure(err, "delete"));
            }
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

const SCOPES: ReadonlyArray<{ value: ChatPromptScope; label: string }> = [
  { value: "page", label: "The page I'm on" },
  { value: "all", label: "Everything I can open" },
];

function PromptForm({ editing, canShare, onCancel, onSave }: { editing: Editing; canShare: boolean; onCancel: () => void; onSave: (draft: PromptDraft) => Promise<string | null> }) {
  const [draft, setDraft] = React.useState(editing.draft);
  const [problem, setProblem] = React.useState<{ field: "name" | "text" | null; message: string } | null>(null);
  const [saving, setSaving] = React.useState(false);
  const id = React.useId();
  const change = (part: Partial<PromptDraft>) => {
    setDraft((d) => ({ ...d, ...part }));
    setProblem(null);
  };
  const described = (field: "name" | "text") => (problem?.field === field ? { "aria-invalid": true as const, "aria-describedby": `${id}-problem` } : {});
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (saving) return;
        const wrong = draftProblem(draft);
        if (wrong) return setProblem(wrong);
        setSaving(true);
        void onSave({ ...draft, name: draft.name.trim(), text: draft.text.trim() }).then((failed) => {
          if (!failed) return;
          setSaving(false);
          setProblem({ field: null, message: failed });
        });
      }}
    >
      <DialogTitle className="text-base font-semibold">{editing.id ? "Edit prompt" : "New prompt"}</DialogTitle>
      <DialogDescription className="sr-only">Its name, what it asks and what it asks about.</DialogDescription>
      <div className="space-y-1.5">
        <label htmlFor={`${id}-name`} className="block text-xs font-medium text-muted-foreground">
          Name
        </label>
        <Input id={`${id}-name`} autoFocus autoComplete="off" value={draft.name} maxLength={CHAT_PROMPT_NAME_MAX_LENGTH} onChange={(e) => change({ name: e.target.value })} {...described("name")} />
      </div>
      <div className="space-y-1.5">
        <label htmlFor={`${id}-text`} className="block text-xs font-medium text-muted-foreground">
          What it asks
        </label>
        <textarea
          id={`${id}-text`}
          rows={6}
          value={draft.text}
          onChange={(e) => change({ text: e.target.value })}
          {...described("text")}
          className={cn(
            "block w-full resize-y rounded-sm border border-input bg-transparent px-2.5 py-2 text-base text-foreground md:text-sm",
            "focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35 aria-[invalid=true]:border-destructive",
          )}
        />
      </div>
      <fieldset className="space-y-1.5">
        <legend className="text-xs font-medium text-muted-foreground">Ask about</legend>
        {SCOPES.map((s) => (
          <label key={s.value} className="flex items-center gap-2 text-sm touch:min-h-10">
            <input type="radio" name={`${id}-scope`} checked={draft.scope === s.value} onChange={() => change({ scope: s.value })} />
            {s.label}
          </label>
        ))}
      </fieldset>
      {canShare && !editing.id ? (
        <label className="flex items-center gap-2 text-sm touch:min-h-10">
          <input type="checkbox" checked={draft.shared} onChange={(e) => change({ shared: e.target.checked })} />
          Share with everyone in the workspace
        </label>
      ) : null}
      {editing.id && !editing.own ? <p className="text-sm text-muted-foreground">Everyone in the workspace uses this one.</p> : null}
      {problem ? (
        <p id={`${id}-problem`} role="alert" className="text-sm text-destructive-strong">
          {problem.message}
        </p>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" loading={saving}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
