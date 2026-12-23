/**
 * Meeting templates in the app (KG-8), as plain functions: the picker's
 * order and value, the Settings form's checks, and what the API's answers
 * mean. Dependency-free apart from the contract's constants; tested in
 * tests/web-console-next.
 *
 * A template is a name plus Markdown instructions: the sections Enhance writes
 * after Summary, Decisions and Action items. Keeper's built-ins come first
 * (`builtin:<slug>`), then the workspace's own (`tpl_…`), which owners and
 * admins add in Settings → Workspace.
 */

import {
  DEFAULT_MEETING_TEMPLATE_ID,
  MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH,
  MEETING_TEMPLATE_NAME_MAX_LENGTH,
  MEETING_TEMPLATES_MAX_PER_WORKSPACE,
  type PublicMeetingTemplate,
} from "@saas/contracts/meetings";

export {
  DEFAULT_MEETING_TEMPLATE_ID,
  MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH,
  MEETING_TEMPLATE_NAME_MAX_LENGTH,
  MEETING_TEMPLATES_MAX_PER_WORKSPACE,
};

type TemplateLike = Pick<PublicMeetingTemplate, "id" | "name" | "builtIn">;

/** The picker's order: the built-ins as Keeper lists them, then the workspace's as the server lists them. */
export function orderTemplates<T extends TemplateLike>(templates: readonly T[]): T[] {
  return [...templates.filter((t) => t.builtIn), ...templates.filter((t) => !t.builtIn)];
}

/**
 * What the picker shows for a meeting: its template when the workspace still
 * has it, otherwise General (a deleted template is not offered, and Enhance
 * would refuse it).
 */
export function pickerValue(meetingTemplateId: string | null, templates: readonly TemplateLike[]): string {
  if (meetingTemplateId && templates.some((t) => t.id === meetingTemplateId)) return meetingTemplateId;
  return DEFAULT_MEETING_TEMPLATE_ID;
}

/** The workspace's own templates, the ones Settings can change. */
export function workspaceTemplates<T extends TemplateLike>(templates: readonly T[]): T[] {
  return templates.filter((t) => !t.builtIn);
}

/** Has the workspace room for another template? */
export function canAddTemplate(templates: readonly TemplateLike[]): boolean {
  return workspaceTemplates(templates).length < MEETING_TEMPLATES_MAX_PER_WORKSPACE;
}

/** The level-2 headings a template's instructions name, in order: its sections. */
export function templateSections(instructions: string): string[] {
  const out: string[] = [];
  for (const line of instructions.split("\n")) {
    const m = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (m && m[1]) out.push(m[1]);
  }
  return out;
}

export interface TemplateDraft {
  name: string;
  instructions: string;
}

export interface TemplateDraftErrors {
  name?: string;
  instructions?: string;
}

/** The form's checks, the server's rules: both fields required, trimmed, within their limits. */
export function templateDraftErrors(draft: TemplateDraft): TemplateDraftErrors {
  const errors: TemplateDraftErrors = {};
  const name = draft.name.trim();
  const instructions = draft.instructions.trim();
  if (name.length === 0) errors.name = "Give the template a name.";
  else if (name.length > MEETING_TEMPLATE_NAME_MAX_LENGTH) {
    errors.name = `Use at most ${MEETING_TEMPLATE_NAME_MAX_LENGTH} characters.`;
  }
  if (instructions.length === 0) errors.instructions = "Say which sections the notes should have.";
  else if (instructions.length > MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH) {
    errors.instructions = `Use at most ${MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH} characters.`;
  }
  return errors;
}

/** The fields an edit changes, trimmed; null when it changes nothing. */
export function templateChanges(
  saved: TemplateDraft,
  draft: TemplateDraft,
): { name?: string; instructions?: string } | null {
  const changes: { name?: string; instructions?: string } = {};
  if (draft.name.trim() !== saved.name) changes.name = draft.name.trim();
  if (draft.instructions.trim() !== saved.instructions) changes.instructions = draft.instructions.trim();
  return Object.keys(changes).length > 0 ? changes : null;
}

/** A starting point for a new template: two example sections to edit. */
export const NEW_TEMPLATE_INSTRUCTIONS = [
  "## Highlights",
  "The most important things said, one bullet each.",
  "",
  "## Follow-ups",
  "What to come back to next time.",
].join("\n");

/** What to tell the person when saving or deleting a template failed. */
export function templateErrorMessage(err: unknown, action: "add" | "save" | "delete"): string {
  const code = (err as { code?: unknown } | null)?.code;
  switch (code) {
    case "template_limit_reached":
      return `A workspace can have ${MEETING_TEMPLATES_MAX_PER_WORKSPACE} templates. Delete one first.`;
    case "not_found":
      return action === "add" ? "Only owners and admins can add templates." : "That template is gone. Reload to see the latest.";
    case "rate_limited":
      return "Too many changes at once. Try again in a moment.";
    case "validation_failed":
      return "Check the name and the instructions.";
  }
  if (action === "add") return "Couldn't add the template";
  if (action === "save") return "Couldn't save the template";
  return "Couldn't delete the template";
}
