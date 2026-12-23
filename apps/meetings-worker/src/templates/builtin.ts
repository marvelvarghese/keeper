// Keeper's built-in meeting templates (KG-8, design §6).
//
// A template is a name plus Markdown instructions: the sections Enhance writes
// after the fixed Summary, Decisions and Action items, each a level-2 heading
// followed by what goes under it. A template may also say to leave Decisions
// out; Summary and Action items are always written (the fixed rules say so).
// Built-ins live here, not in D1: their ids (`builtin:<slug>`) are the same in
// every workspace, and changing one is a deploy, not a migration.

import { BUILTIN_TEMPLATE_ID_PREFIX, DEFAULT_MEETING_TEMPLATE_ID } from "@saas/contracts/meetings";

export interface BuiltinTemplate {
  /** `builtin:<slug>` */
  id: string;
  name: string;
  /** Markdown: the sections after the fixed ones, and what goes in each. */
  instructions: string;
}

function lines(...parts: string[]): string {
  return parts.join("\n");
}

export const GENERAL_TEMPLATE: BuiltinTemplate = {
  id: DEFAULT_MEETING_TEMPLATE_ID,
  name: "General",
  instructions: lines(
    "## Discussion",
    "The main topics discussed, most important first: a bullet per topic with what was said about it.",
    "",
    "## Open questions",
    'Questions raised that the meeting did not answer. Write "- None" when there are none.',
  ),
};

export const ONE_ON_ONE_TEMPLATE: BuiltinTemplate = {
  id: `${BUILTIN_TEMPLATE_ID_PREFIX}one-on-one`,
  name: "1:1",
  instructions: lines(
    "## Updates",
    "What each person shared about their work since last time: progress, wins, what is in the way.",
    "",
    "## Feedback",
    'Feedback given in either direction, written as it was given and attributed only when the notes or transcript say who gave it. Write "- None" when there was none.',
    "",
    "## Growth and goals",
    'Anything said about career, skills or goals. Write "- None" when it did not come up.',
    "",
    "## Follow-ups for next time",
    "Topics either person wants to come back to.",
  ),
};

export const STANDUP_TEMPLATE: BuiltinTemplate = {
  id: `${BUILTIN_TEMPLATE_ID_PREFIX}standup`,
  name: "Standup",
  instructions: lines(
    "Leave out the Decisions section unless something was decided.",
    "",
    "## By person",
    "For each person who gave an update, a bullet with their name (or speaker label) and, as sub-bullets: done since last time, doing next.",
    "",
    "## Blockers",
    'Each blocker, who has it and who offered to help. Write "- None" when nobody is blocked.',
  ),
};

export const INTERVIEW_TEMPLATE: BuiltinTemplate = {
  id: `${BUILTIN_TEMPLATE_ID_PREFIX}interview`,
  name: "Interview",
  instructions: lines(
    "Leave out the Decisions section: an interview's outcome is decided afterwards.",
    "",
    "## Candidate background",
    "Experience, roles and context the candidate described.",
    "",
    "## Questions and answers",
    "Each question asked, as a bullet, with the substance of the answer as a sub-bullet.",
    "",
    "## Strengths",
    "What the answers showed the candidate does well, tied to what they said.",
    "",
    "## Concerns",
    'Gaps or open doubts, tied to what was said. Write "- None noted" when there are none.',
    "",
    "## Candidate's questions",
    'What the candidate asked the interviewers. Write "- None" when they asked nothing.',
    "",
    "Do not give a hire or no-hire recommendation, and do not comment on anything about the candidate other than what they said about their work.",
  ),
};

export const CUSTOMER_CALL_TEMPLATE: BuiltinTemplate = {
  id: `${BUILTIN_TEMPLATE_ID_PREFIX}customer-call`,
  name: "Customer call",
  instructions: lines(
    "## Customer context",
    "Who the customer is, their role, team and situation, as said in the call.",
    "",
    "## Needs and pain points",
    "What they are trying to do and what gets in the way, in their words where it matters.",
    "",
    "## Product feedback",
    'Requests, complaints and praise about the product. Write "- None" when there was none.',
    "",
    "## Objections and risks",
    'Concerns about price, timing, competitors or fit. Write "- None" when none came up.',
    "",
    "## Next steps",
    "What each side agreed to do next, with dates when they were said.",
  ),
};

/** The built-ins, in the order the app lists them. */
export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
  GENERAL_TEMPLATE,
  ONE_ON_ONE_TEMPLATE,
  STANDUP_TEMPLATE,
  INTERVIEW_TEMPLATE,
  CUSTOMER_CALL_TEMPLATE,
];

export function isBuiltinTemplateId(id: string): boolean {
  return id.startsWith(BUILTIN_TEMPLATE_ID_PREFIX);
}

export function findBuiltinTemplate(id: string): BuiltinTemplate | null {
  return BUILTIN_TEMPLATES.find((template) => template.id === id) ?? null;
}
