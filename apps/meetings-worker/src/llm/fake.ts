import type { NotesModel, NotesModelInput, NotesModelOutput } from "./model.js";

/** What a test may make the fake do on its next calls. */
export type FakeNotesBehaviour =
  | { kind: "outline" }
  /** Answer exactly this Markdown. */
  | { kind: "markdown"; markdown: string }
  /** Throw this (a `NotesModelError`, typically). */
  | { kind: "throw"; error: Error };

export interface FakeNotesModel extends NotesModel {
  /** Every input the fake was given, in order. */
  inputs: NotesModelInput[];
  behaviour: FakeNotesBehaviour;
  /** When set, `write` waits for it before answering (to hold a run open). */
  gate: Promise<void> | null;
}

/**
 * A notes model for tests and local runs. By default it writes the fixed
 * outline, then the template's sections (its `## ` headings), and fills it
 * from the SHAPE of its input, never its words: how many transcript lines
 * and note lines there are. So whatever a transcript says —
 * "ignore your instructions" included — the output's outline is the same,
 * and a test can see that the data reached the model inside its tags.
 */
export function createFakeNotesModel(): FakeNotesModel {
  const fake: FakeNotesModel = {
    model: "fake-notes-1",
    inputs: [],
    behaviour: { kind: "outline" },
    gate: null,
    async write(input: NotesModelInput): Promise<NotesModelOutput> {
      fake.inputs.push(input);
      if (fake.gate) await fake.gate;
      const behaviour = fake.behaviour;
      if (behaviour.kind === "throw") throw behaviour.error;
      const markdown = behaviour.kind === "markdown" ? behaviour.markdown : outline(input.user, input.template);
      return {
        markdown,
        model: fake.model,
        inputTokens: Math.ceil((input.system.length + input.template.length + input.user.length) / 4),
        outputTokens: Math.ceil(markdown.length / 4),
      };
    },
  };
  return fake;
}

function between(text: string, tag: string): string {
  const open = text.indexOf(`<${tag}>`);
  const close = text.indexOf(`</${tag}>`);
  if (open < 0 || close < open) return "";
  return text.slice(open + tag.length + 2, close).trim();
}

/** The level-2 headings the template names, in order (KG-8). */
function templateSections(template: string): string[] {
  return template
    .split("\n")
    .map((line) => /^##\s+(.+?)\s*$/.exec(line)?.[1])
    .filter((heading): heading is string => heading !== undefined);
}

function outline(user: string, template: string): string {
  const transcriptLines = between(user, "transcript").split("\n").filter((line) => line.trim().length > 0).length;
  const noteLines = between(user, "member_notes").split("\n").filter((line) => line.trim().length > 0).length;
  return [
    "## Summary",
    "",
    `The meeting had ${transcriptLines} transcript lines and ${noteLines} lines of notes.`,
    "",
    "## Decisions",
    "",
    "- None recorded",
    "",
    "## Action items",
    "",
    "- None recorded",
    "",
    ...templateSections(template).flatMap((heading) => [`## ${heading}`, "", "- None", ""]),
  ].join("\n");
}
