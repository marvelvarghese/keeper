// The prompts every workspace starts with (keeper-chat KH-5). They are the
// member's words, not the system's: a member can copy one and change it.

import type { ChatPromptScope } from "@saas/contracts/chat";

export interface BuiltinPrompt {
  id: string;
  name: string;
  text: string;
  scope: ChatPromptScope;
}

export const BUILTIN_PROMPTS: readonly BuiltinPrompt[] = [
  {
    id: "builtin:summarize",
    name: "Summarize",
    scope: "page",
    text: "Summarize this page. Start with the one thing I should know, then the main points as a short list. If it is a meeting, use what was said as well as its notes.",
  },
  {
    id: "builtin:decisions",
    name: "Decisions",
    scope: "page",
    text: "List the decisions on this page. For each, say what was decided, who decided it and when, if it says so. Then list what was raised and left open. If it is a meeting, look in what was said too.",
  },
  {
    id: "builtin:my-tasks",
    name: "My tasks",
    scope: "all",
    text: "What are my open tasks? Look in the databases that hold tasks for the rows given to me that are not done, and in the notes of this week's meetings for what I said I would do. Sort them by when they are due, those with no date last.",
  },
  {
    id: "builtin:follow-up-email",
    name: "Follow-up email",
    scope: "page",
    text: "Write a follow-up email about this meeting to the people who were in it. Thank them in one line, then what was decided, then who does what by when. Keep it under 200 words and in the language of the meeting. Leave out anything that was said only among colleagues.",
  },
  {
    id: "builtin:weekly-review",
    name: "Weekly review",
    scope: "all",
    text: "Review my last seven days: what was decided in my meetings, what was finished, and what is still open. End with the three things that most need me next week, and why.",
  },
  {
    id: "builtin:prepare",
    name: "Prepare for a meeting",
    scope: "page",
    text: "Prepare me for this meeting. Find earlier meetings and pages with the same people, company or subject, and tell me what we last agreed, what is still open on each side, and three questions worth asking. Keep it to what I can read in two minutes.",
  },
];
