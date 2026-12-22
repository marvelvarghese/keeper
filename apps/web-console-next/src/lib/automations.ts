// KU-5: a database's automations as the builder shows them. Plain functions,
// no React: the draft behind the editor, the sentences in the list, and what
// a run's status and an automation's "off" say. The DOM-less suite tests them.

import { TITLE_KEY, type ActionValue } from "@saas/contracts/actions";
import {
  AUTOMATION_LIMITS,
  MESSAGE_TOKENS,
  TRIGGER_ACTOR_TOKEN,
  parseAutomation,
  type AutomationAction,
  type AutomationDisabledReason,
  type AutomationInput,
  type AutomationRunStatus,
  type AutomationTrigger,
  type PublicAutomation,
  type PublicAutomationRun,
} from "@saas/contracts/automations";
import {
  COMPUTED_PROPERTY_TYPES,
  DERIVED_PROPERTY_TYPES,
  type PropertyValue,
  type PublicDatabase,
  type PublicProperty,
} from "@saas/contracts/databases";
import { fromFilter, isComplete, toFilter, type FilterModel } from "./database-filters";
import { GITHUB_STATE_PROPERTY, type GithubPrState } from "@saas/contracts/github";
import { formatDate } from "./database-values";
import { GITHUB_STATE_WORDS } from "./github-links";

type Properties = readonly PublicProperty[];
type People = ReadonlyMap<string, string>;

export interface AutomationDraft {
  /** Empty until someone names it: then it is called by what it does. */
  name: string;
  triggers: AutomationTrigger[];
  filter: FilterModel;
  actions: AutomationAction[];
}

/** Properties people fill in, so a change to one can set an automation off. */
export function triggerProperties(properties: Properties): PublicProperty[] {
  return properties.filter((p) => !COMPUTED_PROPERTY_TYPES.has(p.type) && !DERIVED_PROPERTY_TYPES.has(p.type));
}

/** Whether a row can hold a pull request, whose state can then set an automation off (KU-7). */
export function hasPullRequests(properties: Properties): boolean {
  return properties.some((p) => p.type === "url");
}

/** Properties an action can set. */
export function settableProperties(properties: Properties): PublicProperty[] {
  return triggerProperties(properties).filter((p) => p.type !== "relation" && p.type !== "files");
}

/** Properties a condition can use: formulas and rollups are computed after it is checked. */
export function conditionProperties(properties: Properties): PublicProperty[] {
  return properties.filter((p) => !DERIVED_PROPERTY_TYPES.has(p.type));
}

/** Whether a trigger can name the value this property becomes. */
export function canBecome(type: PublicProperty["type"]): boolean {
  return type !== "relation" && type !== "files";
}

export function newDraft(properties: Properties): AutomationDraft {
  const status = properties.find((p) => p.type === "status");
  const done = status?.config.options?.find((o) => o.group === "Complete");
  return {
    name: "",
    triggers: [status && done ? { type: "property.changed", propertyId: status.id, to: done.id } : { type: "row.created" }],
    filter: { mode: "and", items: [] },
    actions: [],
  };
}

export function draftOf(a: PublicAutomation): AutomationDraft {
  return { name: a.name, triggers: a.triggers, filter: fromFilter(a.conditions ?? undefined), actions: a.actions };
}

export function newAction(type: AutomationAction["type"], properties: Properties): AutomationAction {
  switch (type) {
    case "set_values":
      return { type, values: {} };
    case "add_row":
      return { type, databaseId: "", values: {} };
    case "notify": {
      const person = properties.find((p) => p.type === "person");
      return { type, to: person ? { personPropertyId: person.id } : {}, message: "{{row.title}}" };
    }
    case "slack":
      return { type, destinationId: "", message: "{{row.title}}" };
    case "emit_event":
      return { type, label: "" };
  }
}

/** The first thing to fill in before the draft can be saved, or the automation to send. */
export function toInput(draft: AutomationDraft, database: PublicDatabase, people: People): { ok: true; input: AutomationInput } | { ok: false; problem: string } {
  const problem = (text: string) => ({ ok: false as const, problem: text });
  if (draft.triggers.length === 0) return problem("Choose when it runs");
  for (const item of draft.filter.items) {
    if ("property" in item && !isComplete(database.properties, item as never)) return problem("Finish or remove the empty condition");
  }
  if (draft.actions.length === 0) return problem("Add something for it to do");
  for (const a of draft.actions) {
    if (a.type === "add_row" && !a.databaseId) return problem("Choose the database to add a row to");
    if (a.type === "set_values" && Object.keys(a.values).length === 0) return problem("Choose a value to set");
    if (a.type === "notify" && !a.to.personPropertyId && !a.to.userIds?.length) return problem("Choose who to notify");
    if (a.type === "slack" && !a.destinationId) return problem("Choose the Slack channel");
    if ((a.type === "notify" || a.type === "slack") && !a.message.trim()) return problem("Write the message");
    if (a.type === "emit_event" && !a.label.trim()) return problem("Name the event");
  }
  const name = draft.name.trim() || suggestedName(draft, database.properties, people);
  const input = { name, triggers: draft.triggers, conditions: toFilter(database.properties, draft.filter) ?? null, actions: draft.actions };
  const parsed = parseAutomation(input as unknown as Record<string, unknown>, false);
  return parsed.ok ? { ok: true, input: parsed.value as AutomationInput } : problem(parsed.error);
}

/** Whether saving `input` over `a` changes what it does, and so whose access it runs with. */
export function redefines(a: PublicAutomation, input: AutomationInput): boolean {
  return JSON.stringify([a.triggers, a.conditions, a.actions]) !== JSON.stringify([input.triggers, input.conditions ?? null, input.actions]);
}

// ── Sentences ─────────────────────────────────────────────────────────────

function nameOf(properties: Properties, id: string): string {
  return id === TITLE_KEY ? "Name" : (properties.find((p) => p.id === id)?.name ?? "a deleted property");
}

/** A value in words: an option's name, "today", a person's name. */
export function valueWords(properties: Properties, propertyId: string, value: ActionValue | PropertyValue, people: People): string {
  const options = properties.find((p) => p.id === propertyId)?.config.options;
  const one = (v: unknown): string => {
    if (v === "@today") return "today";
    if (v === "@now") return "now";
    if (v === "@me") return "whoever it runs as";
    if (v === TRIGGER_ACTOR_TOKEN) return "whoever changed it";
    if (v === true) return "checked";
    if (v === false) return "unchecked";
    if (typeof v === "string") return options?.find((o) => o.id === v)?.name ?? people.get(v) ?? (v.startsWith("usr_") ? "someone" : v);
    if (typeof v === "object" && v !== null && "start" in v) return formatDate(String((v as { start: string }).start));
    return String(v);
  };
  if (value === null || value === "" || (Array.isArray(value) && value.length === 0)) return "empty";
  return Array.isArray(value) ? value.map(one).join(", ") : one(value);
}

export function triggerWords(properties: Properties, t: AutomationTrigger, people: People): string {
  if (t.type === "row.created") return "a row is added";
  if (t.propertyId === GITHUB_STATE_PROPERTY) return t.to ? `its pull request becomes ${GITHUB_STATE_WORDS[t.to as GithubPrState].toLowerCase()}` : "its pull request changes";
  const name = nameOf(properties, t.propertyId);
  return t.to === undefined ? `${name} changes` : `${name} becomes ${valueWords(properties, t.propertyId, t.to, people)}`;
}

export function actionWords(a: AutomationAction, properties: Properties, people: People, databases: ReadonlyMap<string, string> = new Map()): string {
  switch (a.type) {
    case "set_values": {
      const keys = Object.keys(a.values);
      if (a.through) return `set ${keys.length === 1 ? "a value" : `${keys.length} values`} on the rows in ${nameOf(properties, a.through)}`;
      return `set ${keys.map((k) => `${nameOf(properties, k)} to ${valueWords(properties, k, a.values[k]!, people)}`).join(", ")}`;
    }
    case "add_row":
      return `add a row to ${databases.get(a.databaseId) ?? "a database"}`;
    case "notify": {
      const who = [...(a.to.personPropertyId ? [nameOf(properties, a.to.personPropertyId)] : []), ...(a.to.userIds ?? []).map((id) => people.get(id) ?? "someone")];
      return `notify ${who.join(", ")}`;
    }
    case "slack":
      return "post to Slack";
    case "emit_event":
      return `send the event ${a.label}`;
  }
}

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** What an automation is called when nobody names it: "Status becomes Done". */
export function suggestedName(draft: Pick<AutomationDraft, "triggers">, properties: Properties, people: People): string {
  const words = capital(draft.triggers.map((t) => triggerWords(properties, t, people)).join(" or ")) || "New automation";
  return words.length > AUTOMATION_LIMITS.name ? `${words.slice(0, AUTOMATION_LIMITS.name - 1)}…` : words;
}

// ── Status ────────────────────────────────────────────────────────────────

const OFF: Record<AutomationDisabledReason, string> = {
  off: "Off",
  author_lost_access: "Turned off: the person it ran as can no longer edit this database",
  repeated_failures: "Turned off: it kept failing",
  property_changed: "Turned off: a property it uses was deleted",
};

/** The line under an automation's name in the list. */
export function statusLine(a: Pick<PublicAutomation, "enabled" | "disabledReason" | "lastRunAt" | "lastRunStatus">, ago: (iso: string) => string): string {
  if (!a.enabled) return OFF[a.disabledReason ?? "off"];
  if (a.lastRunStatus === "queued" || a.lastRunStatus === "running") return "Running";
  if (!a.lastRunAt) return "Hasn't run yet";
  const when = ago(a.lastRunAt);
  if (a.lastRunStatus === "failed") return `Failed ${when.toLowerCase()}`;
  if (a.lastRunStatus === "skipped") return `Skipped ${when.toLowerCase()}`;
  return `Ran ${when.toLowerCase()}`;
}

export const RUN_WORDS: Record<AutomationRunStatus, string> = { queued: "Waiting", running: "Running", succeeded: "Done", failed: "Failed", skipped: "Skipped" };

/** What a run's second line says, or null: its error, and when it is tried again. */
export function runDetail(run: PublicAutomationRun, time: (iso: string) => string): string | null {
  if (run.status === "queued" && run.error && run.nextAttemptAt) return `${run.error}. Next try at ${time(run.nextAttemptAt)}`;
  return run.error;
}

export function canRetry(run: Pick<PublicAutomationRun, "status">): boolean {
  return run.status === "failed" || run.status === "skipped";
}

/** While something waits or runs, the list is worth reading again. */
export function unsettled(statuses: ReadonlyArray<AutomationRunStatus | null>): boolean {
  return statuses.some((s) => s === "queued" || s === "running");
}

// ── Messages ──────────────────────────────────────────────────────────────

const TOKEN_LABELS: Record<(typeof MESSAGE_TOKENS)[number], string> = {
  "{{row.title}}": "Row name",
  "{{row.url}}": "Link to the row",
  "{{trigger.old}}": "Value before",
  "{{trigger.new}}": "Value after",
  "{{actor.name}}": "Who changed it",
};

/** What the message's Insert menu offers. A property whose name has a brace can't be written as a token. */
export function messageTokens(properties: Properties): Array<{ token: string; label: string }> {
  return [
    ...MESSAGE_TOKENS.map((token) => ({ token, label: TOKEN_LABELS[token] })),
    ...properties.filter((p) => !p.name.includes("}") && !DERIVED_PROPERTY_TYPES.has(p.type) && !COMPUTED_PROPERTY_TYPES.has(p.type)).map((p) => ({ token: `{{prop:${p.name}}}`, label: p.name })),
  ];
}

/** `text` with `token` at the caret, replacing what was selected, and where the caret goes. */
export function insertAt(text: string, token: string, start: number, end: number): { text: string; caret: number } {
  return { text: `${text.slice(0, start)}${token}${text.slice(end)}`, caret: start + token.length };
}
