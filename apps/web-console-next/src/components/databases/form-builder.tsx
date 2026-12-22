"use client";

// KA-7: the form view. The database's properties as questions in one column:
// reorder, mark required, edit the label and help, add or remove one. Share
// sets who may answer ("Workspace members" or "Anyone with the link") and
// makes the public link; Preview shows the form as a submitter sees it, and
// a member can answer it there. Properties a form cannot ask are not offered.

import * as React from "react";
import { ArrowDown, ArrowUp, Copy, Eye, Link2, Plus, X } from "lucide-react";
import type {
  FormConfig,
  PublicDatabase,
  PublicView,
} from "@saas/contracts/databases";
import { KeeperError } from "@saas/sdk";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/toast";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/cn";
import {
  askable,
  defaultForm,
  moveQuestion,
  previewForm,
  withAccess,
} from "@/lib/database-forms";
import { FormFields } from "@/components/forms/form-fields";
import type { useDatabaseActions } from "./use-database";

export interface FormBuilderProps {
  orgId: string;
  database: PublicDatabase;
  view: PublicView;
  editable: boolean;
  actions: ReturnType<typeof useDatabaseActions>;
  members: ReadonlyArray<{ id: string; name: string }>;
}

const input =
  "w-full rounded-sm bg-transparent px-1 outline-none hover:bg-hover focus:bg-hover";

export function FormBuilder({
  orgId,
  database,
  view,
  editable,
  actions,
  members,
}: FormBuilderProps) {
  const { client } = useSession();
  const { toast } = useToast();
  const saved = view.config.form ?? defaultForm(database);
  const [form, setForm] = React.useState<FormConfig>(saved);
  const [preview, setPreview] = React.useState(false);
  const [link, setLink] = React.useState<string | null>(null);
  React.useEffect(
    () => setForm(view.config.form ?? defaultForm(database)),
    [view.config.form, database],
  );

  const save = (next: FormConfig) => {
    setForm(next);
    if (editable)
      actions.updateView.mutate({
        viewId: view.id,
        config: { ...view.config, form: next },
      });
  };
  const names = new Map(
    askable(database, "members").map((p) => [p.id, p.name]),
  );
  const offered = askable(database, form.access).filter(
    (p) => !form.questions.some((q) => q.propertyId === p.id),
  );

  const share = async () => {
    try {
      const res = await client.databases.formLink(orgId, database.id, view.id);
      setLink(`${window.location.origin}${res.url}`);
    } catch (error) {
      toast(
        error instanceof KeeperError && error.message
          ? error.message
          : "Couldn't make the link",
      );
    }
  };
  const revoke = async () => {
    await client.databases
      .revokeFormLink(orgId, database.id, view.id)
      .catch(() => null);
    setLink(null);
    toast("The link no longer works");
  };

  if (preview) {
    return (
      <div className="border-t border-border pt-4">
        <button
          type="button"
          onClick={() => setPreview(false)}
          className="mb-4 inline-flex h-7 items-center gap-1 rounded-sm px-2 text-sm text-muted-foreground hover:bg-hover"
        >
          <X className="h-4 w-4" aria-hidden /> Close preview
        </button>
        <div className="mx-auto grid max-w-[640px] gap-6">
          <header className="grid gap-2">
            <h2 className="text-[30px] font-semibold leading-tight">
              {form.title || view.name}
            </h2>
            {form.description ? (
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                {form.description}
              </p>
            ) : null}
          </header>
          <FormFields
            form={previewForm(form, database, view.name)}
            members={members}
            onSubmit={async (answers) => {
              try {
                await client.databases.submitForm(orgId, database.id, view.id, {
                  answers,
                });
                return { ok: true };
              } catch (error) {
                return {
                  ok: false,
                  message:
                    error instanceof KeeperError && error.message
                      ? error.message
                      : "Couldn't send the answer",
                };
              }
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="border-t border-border pt-4">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div
          role="radiogroup"
          aria-label="Who can answer"
          className="flex gap-0.5"
        >
          {(
            [
              ["members", "Workspace members"],
              ["public", "Anyone with the link"],
            ] as const
          ).map(([a, label]) => (
            <button
              key={a}
              type="button"
              role="radio"
              aria-checked={form.access === a}
              disabled={!editable}
              onClick={() => save(withAccess(form, a, database.properties))}
              className={cn(
                "h-7 rounded-sm px-2 text-sm",
                form.access === a
                  ? "bg-selected"
                  : "text-muted-foreground hover:bg-hover",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {form.access === "public" && editable ? (
          link ? (
            <span className="flex min-w-0 items-center gap-1 text-sm">
              <span className="truncate text-muted-foreground">{link}</span>
              <button
                type="button"
                aria-label="Copy the link"
                onClick={() => void navigator.clipboard.writeText(link)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-sm hover:bg-hover"
              >
                <Copy className="h-4 w-4" aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => void revoke()}
                className="h-7 rounded-sm px-2 text-sm text-muted-foreground hover:bg-hover"
              >
                Revoke
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => void share()}
              className="inline-flex h-7 items-center gap-1 rounded-sm px-2 text-sm text-muted-foreground hover:bg-hover hover:text-foreground"
            >
              <Link2 className="h-4 w-4" aria-hidden /> Get the link
            </button>
          )
        ) : null}
        <button
          type="button"
          onClick={() => setPreview(true)}
          className="ml-auto inline-flex h-7 items-center gap-1 rounded-sm px-2 text-sm text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <Eye className="h-4 w-4" aria-hidden /> Preview
        </button>
      </div>

      <div className="mx-auto grid max-w-[640px] gap-5">
        <div className="grid gap-1">
          <input
            aria-label="Form title"
            defaultValue={form.title}
            disabled={!editable}
            onBlur={(e) =>
              e.target.value !== form.title &&
              save({ ...form, title: e.target.value.slice(0, 200) })
            }
            className={cn(input, "text-[30px] font-semibold leading-tight")}
            placeholder="Untitled form"
          />
          <textarea
            aria-label="Description"
            defaultValue={form.description}
            disabled={!editable}
            rows={2}
            onBlur={(e) =>
              e.target.value !== form.description &&
              save({ ...form, description: e.target.value.slice(0, 2000) })
            }
            className={cn(input, "resize-none text-sm text-muted-foreground")}
            placeholder="Description"
          />
        </div>
        <ol className="grid gap-3">
          {form.questions.map((q, i) => (
            <li
              key={q.propertyId}
              className="group grid gap-1 rounded-md border border-border p-3"
            >
              <div className="flex items-center gap-2">
                <input
                  aria-label="Question"
                  defaultValue={q.label}
                  disabled={!editable}
                  placeholder={names.get(q.propertyId) ?? "Question"}
                  onBlur={(e) =>
                    e.target.value !== q.label &&
                    save({
                      ...form,
                      questions: form.questions.map((x, j) =>
                        j === i
                          ? { ...x, label: e.target.value.slice(0, 200) }
                          : x,
                      ),
                    })
                  }
                  className={cn(input, "flex-1 text-sm font-medium")}
                />
                <span className="shrink-0 text-xs text-faint">
                  {names.get(q.propertyId)}
                </span>
                {editable ? (
                  <span className="flex shrink-0 items-center opacity-60 group-hover:opacity-100">
                    <button
                      type="button"
                      aria-label="Move up"
                      onClick={() =>
                        save({
                          ...form,
                          questions: moveQuestion(form.questions, i, -1),
                        })
                      }
                      className="inline-flex h-6 w-6 items-center justify-center rounded-sm hover:bg-hover"
                    >
                      <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label="Move down"
                      onClick={() =>
                        save({
                          ...form,
                          questions: moveQuestion(form.questions, i, 1),
                        })
                      }
                      className="inline-flex h-6 w-6 items-center justify-center rounded-sm hover:bg-hover"
                    >
                      <ArrowDown className="h-3.5 w-3.5" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label="Remove the question"
                      onClick={() =>
                        save({
                          ...form,
                          questions: form.questions.filter((_, j) => j !== i),
                        })
                      }
                      className="inline-flex h-6 w-6 items-center justify-center rounded-sm hover:bg-hover"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </span>
                ) : null}
              </div>
              <input
                aria-label="Help"
                defaultValue={q.help}
                disabled={!editable}
                placeholder="Help"
                onBlur={(e) =>
                  e.target.value !== q.help &&
                  save({
                    ...form,
                    questions: form.questions.map((x, j) =>
                      j === i
                        ? { ...x, help: e.target.value.slice(0, 500) }
                        : x,
                    ),
                  })
                }
                className={cn(input, "text-xs text-faint")}
              />
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={q.required}
                  disabled={!editable}
                  onChange={(e) =>
                    save({
                      ...form,
                      questions: form.questions.map((x, j) =>
                        j === i ? { ...x, required: e.target.checked } : x,
                      ),
                    })
                  }
                />
                Required
              </label>
            </li>
          ))}
        </ol>
        {editable && offered.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1 justify-self-start rounded-sm px-2 text-sm text-muted-foreground hover:bg-hover hover:text-foreground"
              >
                <Plus className="h-4 w-4" aria-hidden /> Add a question
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="max-h-[50vh] w-56 overflow-y-auto"
            >
              {offered.map((p) => (
                <DropdownMenuItem
                  key={p.id}
                  onSelect={() =>
                    save({
                      ...form,
                      questions: [
                        ...form.questions,
                        {
                          propertyId: p.id,
                          label: p.id === "title" ? "Name" : p.name,
                          help: "",
                          required: false,
                        },
                      ],
                    })
                  }
                >
                  {p.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        <label className="grid gap-1 text-xs text-faint">
          After an answer
          <input
            defaultValue={form.confirmation}
            disabled={!editable}
            onBlur={(e) =>
              e.target.value !== form.confirmation &&
              save({ ...form, confirmation: e.target.value.slice(0, 500) })
            }
            className="h-8 rounded-sm bg-hover px-2 text-sm text-foreground outline-none"
          />
        </label>
      </div>
    </div>
  );
}
