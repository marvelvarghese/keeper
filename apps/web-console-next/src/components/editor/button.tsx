"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { createReactBlockSpec } from "@blocknote/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BUTTON_BLOCK_CONFIG } from "@saas/blocks/schema";
import { markdownToBlocks } from "@saas/blocks/markdown";
import {
  ACTION_TYPES,
  TITLE_KEY,
  parseActions,
  resolveActionValues,
  safeActionUrl,
  serializeActions,
  type Action,
  type ActionValue,
} from "@saas/contracts/actions";
import type { PublicProperty } from "@saas/contracts/databases";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { cachedTreePages } from "@/components/pages/use-pages";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";
import { useEditorPage } from "./editor-page-context";

// A button (KB-6, design 2.6): runs its actions, as the person who clicks
// it, through the routes they already use, so their permissions apply (a
// viewer's add_row is refused by the route like any other write). The
// actions are a prop anyone who can edit the page can write: they are parsed
// with the shared validator (`@saas/contracts/actions`) before each run, and
// a button whose actions do not parse does nothing but say so.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseEditor = any;

const LABELS: Record<Action["type"], string> = {
  insert_blocks: "Insert blocks",
  add_row: "Add a row to a database",
  set_values: "Set this row's values",
  open_url: "Open a link",
};

export const ButtonBlock = createReactBlockSpec(BUTTON_BLOCK_CONFIG, {
  render: function ButtonRender({ block, editor }) {
    const { workspace } = useFrame();
    const { client } = useSession();
    const page = useEditorPage();
    const router = useRouter();
    const qc = useQueryClient();
    const { toast } = useToast();
    const [running, setRunning] = React.useState(false);
    const [editing, setEditing] = React.useState(false);
    const editable = (editor as LooseEditor).isEditable as boolean;

    const run = async () => {
      const parsed = parseActions(block.props.actions);
      if (!parsed.ok) {
        toast(`This button can't run: ${parsed.error}`);
        return;
      }
      if (parsed.actions.length === 0) {
        if (editable) setEditing(true);
        return;
      }
      setRunning(true);
      const ctx = { now: new Date(), userId: page.userId ?? "" };
      try {
        for (const action of parsed.actions) {
          switch (action.type) {
            case "insert_blocks": {
              if (!editable) throw new Error("You can't edit this page");
              const current = (editor as LooseEditor).getBlock(block.id);
              if (current) (editor as LooseEditor).insertBlocks(action.blocks, current, action.where === "above" ? "before" : "after");
              break;
            }
            case "add_row": {
              const values = resolveActionValues(action.values, ctx);
              const title = typeof values[TITLE_KEY] === "string" ? (values[TITLE_KEY] as string) : undefined;
              delete values[TITLE_KEY];
              const made = await client.databases.createRow(workspace.id, action.databaseId, { ...(title ? { title } : {}), values });
              void qc.invalidateQueries();
              if (action.open) router.push(pagePath(workspace.slug, made.page.id));
              break;
            }
            case "set_values": {
              if (page.kind !== "row") throw new Error("Set values works on a database row's page");
              const values = resolveActionValues(action.values, ctx);
              delete values[TITLE_KEY];
              await client.databases.updateValues(workspace.id, page.pageId, values);
              void qc.invalidateQueries();
              break;
            }
            case "open_url": {
              const url = safeActionUrl(action.url);
              if (url) window.open(url, "_blank", "noopener,noreferrer");
              break;
            }
          }
        }
      } catch (err) {
        const code = (err as { code?: string }).code;
        toast(code === "not_found" ? "You can't do that here" : err instanceof Error && err.message ? err.message : "The button didn't finish");
      } finally {
        setRunning(false);
      }
    };

    return (
      <div contentEditable={false} className="group/button flex w-full items-center gap-1">
        <button
          type="button"
          disabled={running}
          onClick={() => void run()}
          className="h-8 rounded-[6px] border border-border bg-transparent px-3 text-sm text-foreground transition-colors hover:bg-hover disabled:opacity-60"
        >
          {block.props.label || "Button"}
        </button>
        {editable ? (
          <button
            type="button"
            aria-label="Edit button"
            onClick={() => setEditing(true)}
            className="flex h-7 w-7 items-center justify-center rounded-[4px] text-faint opacity-0 transition-opacity hover:bg-hover hover:text-foreground focus:opacity-100 group-hover/button:opacity-100"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
        ) : null}
        {editing ? (
          <ButtonEditor
            label={block.props.label}
            actions={block.props.actions}
            pageKind={page.kind}
            parentId={page.databaseId}
            onCancel={() => setEditing(false)}
            onSave={(label, actions) => {
              (editor as LooseEditor).updateBlock(block, { props: { label, actions } });
              setEditing(false);
            }}
          />
        ) : null}
      </div>
    );
  },
});

type Draft =
  | { type: "insert_blocks"; markdown: string; where: "below" | "above" }
  | { type: "add_row"; databaseId: string; values: Record<string, ActionValue>; open: boolean }
  | { type: "set_values"; values: Record<string, ActionValue> }
  | { type: "open_url"; url: string };

function toDraft(a: Action): Draft {
  if (a.type !== "insert_blocks") return a;
  // Shown as Markdown; the blocks are rebuilt from it on save.
  const md = a.blocks
    .map((b) => {
      const text = typeof b.content === "string" ? b.content : Array.isArray(b.content) ? b.content.map((c: { text?: string }) => c.text ?? "").join("") : "";
      if (b.type === "checkListItem") return `- [ ] ${text}`;
      if (b.type === "bulletListItem") return `- ${text}`;
      if (b.type === "heading") return `## ${text}`;
      return text;
    })
    .join("\n");
  return { type: "insert_blocks", markdown: md, where: a.where };
}

function fromDraft(d: Draft): Action {
  if (d.type !== "insert_blocks") return d;
  const blocks = markdownToBlocks(d.markdown).map((b) => {
    const rest = { ...b };
    delete rest.id;
    return rest;
  });
  return { type: "insert_blocks", blocks: blocks as never, where: d.where };
}

function ButtonEditor(props: {
  label: string;
  actions: string;
  pageKind: string;
  parentId: string | null;
  onCancel: () => void;
  onSave: (label: string, actions: string) => void;
}) {
  const [label, setLabel] = React.useState(props.label || "Button");
  const parsed = parseActions(props.actions);
  const [drafts, setDrafts] = React.useState<Draft[]>(() => (parsed.ok ? parsed.actions.map(toDraft) : []));
  const [error, setError] = React.useState<string | null>(parsed.ok ? null : parsed.error);

  const update = (i: number, d: Draft) => setDrafts((prev) => prev.map((x, j) => (j === i ? d : x)));
  const add = (type: Action["type"]) =>
    setDrafts((prev) => [
      ...prev,
      type === "insert_blocks"
        ? { type, markdown: "- [ ] ", where: "below" }
        : type === "add_row"
          ? { type, databaseId: "", values: {}, open: false }
          : type === "set_values"
            ? { type, values: {} }
            : { type, url: "https://" },
    ]);

  const save = () => {
    const actions = drafts.map(fromDraft);
    const json = serializeActions(actions);
    const check = parseActions(json);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    props.onSave(label.trim().slice(0, 80) || "Button", json);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && props.onCancel()}>
      <DialogContent className="max-w-lg">
        <DialogTitle>Edit button</DialogTitle>
        <div className="flex flex-col gap-3 text-sm">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Label</span>
            <input value={label} onChange={(e) => setLabel(e.target.value)} className="h-8 rounded-[4px] border border-border bg-transparent px-2" />
          </label>
          {drafts.map((d, i) => (
            <div key={i} className="flex flex-col gap-2 rounded-[6px] border border-border p-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">{LABELS[d.type]}</span>
                <button type="button" aria-label="Remove action" onClick={() => setDrafts((prev) => prev.filter((_, j) => j !== i))} className="flex h-6 w-6 items-center justify-center rounded-[4px] text-faint hover:bg-hover hover:text-foreground">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <ActionFields draft={d} parentId={props.parentId} onChange={(next) => update(i, next)} />
            </div>
          ))}
          <div className="flex flex-wrap gap-1">
            {ACTION_TYPES.filter((t) => t !== "set_values" || props.pageKind === "row").map((t) => (
              <button key={t} type="button" onClick={() => add(t)} className="flex h-7 items-center gap-1 rounded-[4px] px-2 text-xs text-muted-foreground hover:bg-hover hover:text-foreground">
                <Plus className="h-3.5 w-3.5" /> {LABELS[t]}
              </button>
            ))}
          </div>
          {error ? <p className="text-xs text-muted-foreground">{error}</p> : null}
        </div>
        <DialogFooter>
          <button type="button" onClick={props.onCancel} className="h-8 rounded-[6px] px-3 text-xs text-muted-foreground hover:bg-hover">Cancel</button>
          <button type="button" onClick={save} className="h-8 rounded-[6px] border border-border px-3 text-xs text-foreground hover:bg-hover">Save</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ActionFields({ draft, parentId, onChange }: { draft: Draft; parentId: string | null; onChange: (d: Draft) => void }) {
  const { workspace } = useFrame();
  const qc = useQueryClient();
  switch (draft.type) {
    case "insert_blocks":
      return (
        <>
          <textarea value={draft.markdown} rows={4} onChange={(e) => onChange({ ...draft, markdown: e.target.value })} aria-label="Blocks to insert, in Markdown" className="rounded-[4px] border border-border bg-transparent px-2 py-1 font-mono text-xs" />
          <select value={draft.where} onChange={(e) => onChange({ ...draft, where: e.target.value === "above" ? "above" : "below" })} className="h-7 w-fit rounded-[4px] border border-border bg-transparent px-1 text-xs">
            <option value="below">Below the button</option>
            <option value="above">Above the button</option>
          </select>
        </>
      );
    case "open_url":
      return <input value={draft.url} onChange={(e) => onChange({ ...draft, url: e.target.value })} aria-label="Link (https)" className="h-8 rounded-[4px] border border-border bg-transparent px-2 text-xs" />;
    case "add_row": {
      const databases = cachedTreePages(qc, workspace.id).filter((p) => p.kind === "database");
      return (
        <>
          <select value={draft.databaseId} onChange={(e) => onChange({ ...draft, databaseId: e.target.value, values: {} })} aria-label="Database" className="h-8 rounded-[4px] border border-border bg-transparent px-1 text-xs">
            <option value="">Choose a database…</option>
            {databases.map((db) => (
              <option key={db.id} value={db.id}>{db.title || "Untitled"}</option>
            ))}
          </select>
          {draft.databaseId ? <ValueFields databaseId={draft.databaseId} values={draft.values} onChange={(values) => onChange({ ...draft, values })} withTitle /> : null}
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={draft.open} onChange={(e) => onChange({ ...draft, open: e.target.checked })} /> Open the new row
          </label>
        </>
      );
    }
    case "set_values":
      return parentId ? <ValueFields databaseId={parentId} values={draft.values} onChange={(values) => onChange({ ...draft, values })} /> : null;
  }
}

/** One field per settable property: a literal, or a token (@today, @now, @me) where it fits. */
function ValueFields({ databaseId, values, onChange, withTitle = false }: { databaseId: string; values: Record<string, ActionValue>; onChange: (v: Record<string, ActionValue>) => void; withTitle?: boolean }) {
  const { workspace } = useFrame();
  const { client } = useSession();
  const db = useQuery({ queryKey: ["button-db", workspace.id, databaseId], queryFn: () => client.databases.get(workspace.id, databaseId), retry: false });
  const set = (key: string, value: ActionValue | undefined) => {
    const next = { ...values };
    if (value === undefined || value === "") delete next[key];
    else next[key] = value;
    onChange(next);
  };
  if (db.isError) return <p className="text-xs text-faint">This database can't be opened.</p>;
  const props = (db.data?.database.properties ?? []) as PublicProperty[];
  return (
    <div className="flex flex-col gap-1.5">
      {withTitle ? <Field label="Title"><input value={typeof values[TITLE_KEY] === "string" ? (values[TITLE_KEY] as string) : ""} placeholder="Text, or @today" onChange={(e) => set(TITLE_KEY, e.target.value)} className="h-7 flex-1 rounded-[4px] border border-border bg-transparent px-2 text-xs" /></Field> : null}
      {props.map((p) => {
        const v = values[p.id];
        const type = p.type as string;
        if (type === "date") {
          return (
            <Field key={p.id} label={p.name}>
              <select value={typeof v === "string" ? v : ""} onChange={(e) => set(p.id, e.target.value || undefined)} className="h-7 rounded-[4px] border border-border bg-transparent px-1 text-xs">
                <option value="">Leave empty</option>
                <option value="@today">Today (@today)</option>
                <option value="@now">Now (@now)</option>
              </select>
            </Field>
          );
        }
        if (type === "person") {
          return (
            <Field key={p.id} label={p.name}>
              <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={v === "@me"} onChange={(e) => set(p.id, e.target.checked ? "@me" : undefined)} /> Whoever clicks (@me)</label>
            </Field>
          );
        }
        if (type === "checkbox") {
          return (
            <Field key={p.id} label={p.name}>
              <select value={v === true ? "true" : v === false ? "false" : ""} onChange={(e) => set(p.id, e.target.value === "" ? undefined : e.target.value === "true")} className="h-7 rounded-[4px] border border-border bg-transparent px-1 text-xs">
                <option value="">Leave as is</option>
                <option value="true">Checked</option>
                <option value="false">Unchecked</option>
              </select>
            </Field>
          );
        }
        if (type === "select" || type === "status") {
          const options = (p.config as { options?: Array<{ id: string; name: string }> }).options ?? [];
          return (
            <Field key={p.id} label={p.name}>
              <select value={typeof v === "string" ? v : ""} onChange={(e) => set(p.id, e.target.value || undefined)} className="h-7 rounded-[4px] border border-border bg-transparent px-1 text-xs">
                <option value="">Leave empty</option>
                {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </Field>
          );
        }
        if (type === "text" || type === "url" || type === "email" || type === "phone" || type === "number") {
          return (
            <Field key={p.id} label={p.name}>
              <input value={v === undefined || v === null ? "" : String(v)} onChange={(e) => set(p.id, type === "number" ? (e.target.value === "" ? undefined : Number(e.target.value)) : e.target.value)} className="h-7 flex-1 rounded-[4px] border border-border bg-transparent px-2 text-xs" />
            </Field>
          );
        }
        return null;
      })}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-28 shrink-0 truncate text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}
