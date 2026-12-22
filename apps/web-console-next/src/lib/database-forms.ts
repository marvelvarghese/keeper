// KA-7: a form's questions in the app — which properties can be asked, a new
// form's first questions, reordering, the public form's shape for a preview,
// and turning what someone typed into answers the API takes. Plain functions,
// tested in the app's jest suite.

import {
  FORM_TYPES,
  MEMBERS_ONLY_FORM_TYPES,
  type FormConfig,
  type FormQuestion,
  type PropertyValue,
  type PublicDatabase,
  type PublicForm,
  type PublicProperty,
} from "@saas/contracts/databases";

/** The properties a form can ask (with the row's name first), for members or the public. */
export function askable(
  database: Pick<PublicDatabase, "properties">,
  access: FormConfig["access"],
): Array<{ id: string; name: string; type: string }> {
  return [
    { id: "title", name: "Name", type: "text" },
    ...database.properties
      .filter(
        (p) =>
          FORM_TYPES.has(p.type) &&
          !(access === "public" && MEMBERS_ONLY_FORM_TYPES.has(p.type)),
      )
      .map((p) => ({ id: p.id, name: p.name, type: p.type })),
  ];
}

/** A new form: the database's title, its name question (required) and its first askable properties. */
export function defaultForm(
  database: Pick<PublicDatabase, "title" | "properties">,
): FormConfig {
  const questions: FormQuestion[] = askable(database, "members")
    .slice(0, 5)
    .map((p) => ({
      propertyId: p.id,
      label: p.id === "title" ? "Name" : p.name,
      help: "",
      required: p.id === "title",
    }));
  return {
    title: database.title || "Untitled form",
    description: "",
    questions,
    access: "members",
    closedAt: null,
    confirmation: "Thanks, we got your answer.",
  };
}

/** The questions with one moved up (-1) or down (+1); unchanged at an end. */
export function moveQuestion(
  questions: readonly FormQuestion[],
  index: number,
  by: -1 | 1,
): FormQuestion[] {
  const to = index + by;
  if (to < 0 || to >= questions.length) return [...questions];
  const out = [...questions];
  [out[index], out[to]] = [out[to]!, out[index]!];
  return out;
}

/** Turning a form public drops what a public form cannot ask. */
export function withAccess(
  form: FormConfig,
  access: FormConfig["access"],
  properties: readonly PublicProperty[],
): FormConfig {
  if (access === "members") return { ...form, access };
  const typeOf = new Map(properties.map((p) => [p.id, p.type]));
  return {
    ...form,
    access,
    questions: form.questions.filter(
      (q) =>
        q.propertyId === "title" ||
        !MEMBERS_ONLY_FORM_TYPES.has(typeOf.get(q.propertyId) ?? "text"),
    ),
  };
}

/** The form as a submitter sees it (what the public route answers), for the builder's preview. */
export function previewForm(
  form: FormConfig,
  database: Pick<PublicDatabase, "properties">,
  viewName: string,
): PublicForm {
  const byId = new Map(database.properties.map((p) => [p.id, p]));
  return {
    title: form.title || viewName,
    description: form.description,
    confirmation: form.confirmation,
    questions: form.questions.flatMap((q) => {
      if (q.propertyId === "title")
        return [
          {
            id: "title",
            label: q.label || "Name",
            help: q.help,
            required: q.required,
            type: "text" as const,
          },
        ];
      const p = byId.get(q.propertyId);
      if (!p || !FORM_TYPES.has(p.type)) return [];
      const options = p.config.options?.map((o) => ({
        id: o.id,
        name: o.name,
      }));
      return [
        {
          id: q.propertyId,
          label: q.label || p.name,
          help: q.help,
          required: q.required,
          type: p.type,
          ...(options ? { options } : {}),
        },
      ];
    }),
  };
}

/** What a field holds while someone fills it in. */
export type FieldInput = string | boolean | string[];

/**
 * The answers to send: typed by each question's type, blanks left out.
 * Answers' own errors (a bad email, say) are the API's to find.
 */
export function toAnswers(
  form: Pick<PublicForm, "questions">,
  inputs: Readonly<Record<string, FieldInput>>,
): Record<string, PropertyValue> {
  const out: Record<string, PropertyValue> = {};
  for (const q of form.questions) {
    const v = inputs[q.id];
    if (v === undefined) continue;
    if (q.type === "checkbox") {
      if (v === true) out[q.id] = true;
      continue;
    }
    if (Array.isArray(v)) {
      if (v.length > 0) out[q.id] = v;
      continue;
    }
    if (typeof v !== "string" || v.trim() === "") continue;
    if (q.type === "number") {
      const n = Number(v);
      out[q.id] = Number.isFinite(n) ? n : v;
    } else if (q.type === "date") out[q.id] = { start: v };
    else if (q.type === "person") out[q.id] = [v];
    else out[q.id] = v;
  }
  return out;
}

/** The required questions still blank, by id. */
export function missingRequired(
  form: Pick<PublicForm, "questions">,
  inputs: Readonly<Record<string, FieldInput>>,
): string[] {
  const answers = toAnswers(form, inputs);
  return form.questions
    .filter(
      (q) => q.required && answers[q.id] === undefined && q.type !== "checkbox",
    )
    .map((q) => q.id);
}
