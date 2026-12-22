"use client";

// KA-7: a form as its submitter fills it in — the title, the description,
// the questions in one column and a primary Submit — shared by the public
// page (/f/<slug>) and the builder's preview. Errors show under the question
// they belong to; after a submission the confirmation line replaces it all.

import * as React from "react";
import type { PropertyValue, PublicForm } from "@saas/contracts/databases";
import { cn } from "@/lib/cn";
import {
  missingRequired,
  toAnswers,
  type FieldInput,
} from "@/lib/database-forms";

export type SubmitResult =
  { ok: true } | { ok: false; message: string; question?: string | undefined };

export interface FormFieldsProps {
  form: PublicForm;
  /** For a members' form: who a person question can name. */
  members?: ReadonlyArray<{ id: string; name: string }>;
  onSubmit: (answers: Record<string, PropertyValue>) => Promise<SubmitResult>;
  /** The preview in the builder submits for real only when asked. */
  submitLabel?: string;
}

const field =
  "h-9 w-full rounded-md border border-border bg-background px-3 text-sm outline-none focus:border-primary";

export function FormFields({
  form,
  members = [],
  onSubmit,
  submitLabel = "Submit",
}: FormFieldsProps) {
  const [inputs, setInputs] = React.useState<Record<string, FieldInput>>({});
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [general, setGeneral] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState(false);
  const set = (id: string, v: FieldInput) =>
    setInputs((prev) => ({ ...prev, [id]: v }));

  if (done) {
    return (
      <div className="grid gap-4">
        <p className="text-base">
          {form.confirmation || "Thanks, we got your answer."}
        </p>
        <button
          type="button"
          onClick={() => {
            setInputs({});
            setDone(false);
          }}
          className="justify-self-start text-sm text-muted-foreground underline-offset-2 hover:underline"
        >
          Answer again
        </button>
      </div>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const missing = missingRequired(form, inputs);
    if (missing.length > 0) {
      setErrors(
        Object.fromEntries(missing.map((id) => [id, "An answer is required"])),
      );
      return;
    }
    setErrors({});
    setGeneral(null);
    setBusy(true);
    try {
      const res = await onSubmit(toAnswers(form, inputs));
      if (res.ok) setDone(true);
      else if (res.question) setErrors({ [res.question]: res.message });
      else setGeneral(res.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-6" noValidate>
      {form.questions.map((q) => {
        const id = `q-${q.id}`;
        const v = inputs[q.id];
        return (
          <div key={q.id} className="grid gap-1.5">
            <label htmlFor={id} className="text-sm font-medium">
              {q.label}
              {q.required ? (
                <span className="ml-0.5 text-faint" aria-hidden>
                  *
                </span>
              ) : null}
            </label>
            {q.help ? <p className="text-xs text-faint">{q.help}</p> : null}
            {q.type === "checkbox" ? (
              <input
                id={id}
                type="checkbox"
                checked={v === true}
                onChange={(e) => set(q.id, e.target.checked)}
                className="h-4 w-4 justify-self-start"
              />
            ) : q.type === "select" || q.type === "status" ? (
              <select
                id={id}
                value={typeof v === "string" ? v : ""}
                onChange={(e) => set(q.id, e.target.value)}
                className={field}
                aria-required={q.required}
              >
                <option value="">Choose…</option>
                {(q.options ?? []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            ) : q.type === "multi_select" ? (
              <fieldset
                id={id}
                className="grid gap-1"
                aria-required={q.required}
              >
                {(q.options ?? []).map((o) => {
                  const list = Array.isArray(v) ? v : [];
                  return (
                    <label
                      key={o.id}
                      className="flex items-center gap-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        checked={list.includes(o.id)}
                        onChange={(e) =>
                          set(
                            q.id,
                            e.target.checked
                              ? [...list, o.id]
                              : list.filter((x) => x !== o.id),
                          )
                        }
                      />
                      {o.name}
                    </label>
                  );
                })}
              </fieldset>
            ) : q.type === "person" ? (
              <select
                id={id}
                value={typeof v === "string" ? v : ""}
                onChange={(e) => set(q.id, e.target.value)}
                className={field}
              >
                <option value="">Choose someone…</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            ) : q.type === "relation" ? (
              <p className="text-sm text-faint">
                Linked pages are added from the database.
              </p>
            ) : q.type === "text" && q.id !== "title" ? (
              <textarea
                id={id}
                rows={3}
                value={typeof v === "string" ? v : ""}
                onChange={(e) => set(q.id, e.target.value)}
                className={cn(field, "h-auto py-2")}
                aria-required={q.required}
              />
            ) : (
              <input
                id={id}
                type={
                  q.type === "number"
                    ? "number"
                    : q.type === "date"
                      ? "date"
                      : q.type === "email"
                        ? "email"
                        : q.type === "url"
                          ? "url"
                          : q.type === "phone"
                            ? "tel"
                            : "text"
                }
                value={typeof v === "string" ? v : ""}
                onChange={(e) => set(q.id, e.target.value)}
                className={field}
                aria-required={q.required}
                aria-invalid={errors[q.id] ? true : undefined}
              />
            )}
            {errors[q.id] ? (
              <p className="text-xs text-[#c4555b]">{errors[q.id]}</p>
            ) : null}
          </div>
        );
      })}
      {general ? <p className="text-sm text-[#c4555b]">{general}</p> : null}
      <button
        type="submit"
        disabled={busy}
        className="h-10 justify-self-start rounded-md bg-primary px-5 text-sm font-medium text-primary-foreground disabled:opacity-50"
      >
        {submitLabel}
      </button>
    </form>
  );
}
