// Database automations (keeper-automation KU-4, design §4): when a row is
// added or a property changes, and the row meets the conditions, do these
// things as the automation's author. `parseAutomation` is the one validator
// of the shape; pages-worker checks it against the database besides.

import { ACTIONS_MAX, parseAction, type ActionValue } from "./actions.js";
import { GITHUB_PR_STATES, GITHUB_STATE_PROPERTY } from "./github.js";
import { SLACK_DESTINATION_ID_RE } from "./slack.js";
import type { PropertyFilterGroup, PropertyValue } from "./databases.js";

/** Who made the change that set the automation off, for a person property. */
export const TRIGGER_ACTOR_TOKEN = "@trigger.actor";

export type AutomationTrigger =
  /** A row was added: in the app, by a form, the API or an agent. */
  | { type: "row.created" }
  /**
   * A property changed; with `to`, changed to that value (null: was cleared).
   * `github.state` in place of a property (KU-7): the state of a pull request
   * a URL property points at, `to` being open, draft, merged or closed.
   */
  | { type: "property.changed"; propertyId: string; to?: PropertyValue };

export type AutomationAction =
  /** Add a row to a database. */
  | { type: "add_row"; databaseId: string; values: Record<string, ActionValue> }
  /** Set values on the row, or with `through` (a relation property) on the rows it links to. */
  | { type: "set_values"; values: Record<string, ActionValue>; through?: string }
  /** An inbox item and an email to these members and to whoever a person property names. */
  | { type: "notify"; to: { userIds?: string[]; personPropertyId?: string }; message: string }
  /** A message in a Slack channel the workspace has added (`slk_…`), with a link to the row (KU-6). */
  | { type: "slack"; destinationId: string; message: string }
  /** Append `automation.fired`, which webhooks deliver. */
  | { type: "emit_event"; label: string };

export type AutomationActionType = AutomationAction["type"];

export const AUTOMATION_LIMITS = {
  /** Automations a database holds, and how many of them may be on. */
  perDatabase: 50,
  enabledPerDatabase: 20,
  triggers: 5,
  actions: ACTIONS_MAX,
  name: 100,
  message: 1000,
  label: 100,
  userIds: 20,
  /** Rows one `set_values` through a relation changes. */
  relatedRows: 25,
  /** The most JSON an automation's triggers, conditions and actions take together. */
  bytes: 16 * 1024,
} as const;

/** Tokens a message fills in. `{{prop:Name}}` is a property by its name. */
export const MESSAGE_TOKENS = ["{{row.title}}", "{{row.url}}", "{{trigger.old}}", "{{trigger.new}}", "{{actor.name}}"] as const;

export type AutomationDisabledReason =
  | "off"
  /** The author can no longer edit the database. */
  | "author_lost_access"
  /** Twenty runs in a row failed. */
  | "repeated_failures"
  /** A property it uses was deleted. */
  | "property_changed";

export type AutomationRunStatus = "queued" | "running" | "succeeded" | "failed" | "skipped";

export interface PublicAutomation {
  /** `aut_<32 hex>`. */
  id: string;
  databaseId: string;
  name: string;
  enabled: boolean;
  /** Why it is off, or null when it is on. */
  disabledReason: AutomationDisabledReason | null;
  triggers: AutomationTrigger[];
  /** Checked on the row after the change; null for none. */
  conditions: PropertyFilterGroup | null;
  actions: AutomationAction[];
  /** Whose access it runs with: whoever last changed what it does or turned it on. */
  author: string;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  lastRunStatus: AutomationRunStatus | null;
}

/** What anyone who can open the database sees of an automation (`GET /databases/{id}`). */
export interface AutomationSummary {
  id: string;
  name: string;
  enabled: boolean;
  triggers: AutomationTrigger[];
}

export interface PublicAutomationRun {
  /** `arn_<32 hex>`. */
  id: string;
  status: AutomationRunStatus;
  /** The row that set it off, or null when the caller cannot open it. */
  row: { id: string; title: string } | null;
  attempts: number;
  /** When a waiting run is tried next. */
  nextAttemptAt: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface AutomationInput {
  name: string;
  enabled?: boolean;
  triggers: AutomationTrigger[];
  conditions?: PropertyFilterGroup | null;
  actions: AutomationAction[];
}

export interface ListAutomationsResponse {
  automations: PublicAutomation[];
}
export interface AutomationResponse {
  automation: PublicAutomation;
}
export interface ListAutomationRunsResponse {
  runs: PublicAutomationRun[];
  nextCursor: string | null;
}
export interface AutomationRunResponse {
  run: PublicAutomationRun;
}

const PROPERTY_ID_RE = /^prop_[0-9a-f]{32}$/;
const USER_ID_RE = /^usr_[0-9a-f]{32}$/;

export type Parsed<T> = { ok: true; value: T } | { ok: false; field: string; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function text(raw: unknown, max: number): string | null {
  const s = typeof raw === "string" ? raw.trim() : "";
  return s.length > 0 && s.length <= max ? s : null;
}

function isPropertyValue(v: unknown): v is PropertyValue {
  // The shape is KB-6's: a value set_values would take, tokens aside.
  return parseAction({ type: "set_values", values: { title: v } }).ok;
}

export function parseTriggers(raw: unknown): Parsed<AutomationTrigger[]> {
  const bad = (error: string): Parsed<never> => ({ ok: false, field: "triggers", error });
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > AUTOMATION_LIMITS.triggers) return bad(`Send 1 to ${AUTOMATION_LIMITS.triggers} triggers`);
  const out: AutomationTrigger[] = [];
  for (const t of raw as unknown[]) {
    if (!isRecord(t)) return bad("A trigger must be an object");
    if (t.type === "row.created") out.push({ type: "row.created" });
    else if (t.type === "property.changed") {
      if (t.propertyId === GITHUB_STATE_PROPERTY) {
        if (t.to !== undefined && !(GITHUB_PR_STATES as readonly unknown[]).includes(t.to)) return bad(`to must be one of ${GITHUB_PR_STATES.join(", ")}`);
        out.push({ type: "property.changed", propertyId: GITHUB_STATE_PROPERTY, ...(t.to !== undefined ? { to: t.to as string } : {}) });
        continue;
      }
      if (typeof t.propertyId !== "string" || !PROPERTY_ID_RE.test(t.propertyId)) return bad("propertyId must be a property's id");
      if (t.to !== undefined && !isPropertyValue(t.to)) return bad("to must be a property value");
      out.push({ type: "property.changed", propertyId: t.propertyId, ...(t.to !== undefined ? { to: t.to as PropertyValue } : {}) });
    } else return bad(`Unknown trigger "${String(t.type)}"`);
  }
  return { ok: true, value: out };
}

function parseNotify(raw: Record<string, unknown>): AutomationAction | string {
  const message = text(raw.message, AUTOMATION_LIMITS.message);
  if (!message) return `notify needs a message of at most ${AUTOMATION_LIMITS.message} characters`;
  const to = isRecord(raw.to) ? raw.to : {};
  const userIds = to.userIds ?? [];
  if (!Array.isArray(userIds) || userIds.length > AUTOMATION_LIMITS.userIds || !userIds.every((u) => typeof u === "string" && USER_ID_RE.test(u))) {
    return `to.userIds must be at most ${AUTOMATION_LIMITS.userIds} user ids`;
  }
  const person = to.personPropertyId;
  if (person !== undefined && (typeof person !== "string" || !PROPERTY_ID_RE.test(person))) return "to.personPropertyId must be a property's id";
  if (userIds.length === 0 && person === undefined) return "notify needs someone to notify";
  return {
    type: "notify",
    to: { ...(userIds.length > 0 ? { userIds: [...new Set(userIds as string[])] } : {}), ...(person !== undefined ? { personPropertyId: person } : {}) },
    message,
  };
}

function parseAutomationAction(raw: unknown): AutomationAction | string {
  if (!isRecord(raw)) return "an action must be an object";
  switch (raw.type) {
    case "add_row":
    case "set_values": {
      const parsed = parseAction(raw);
      if (!parsed.ok) return parsed.error;
      const a = parsed.action;
      if (a.type === "add_row") return { type: "add_row", databaseId: a.databaseId, values: a.values };
      if (a.type !== "set_values") return "unknown action";
      if (Object.keys(a.values).length === 0) return "set_values needs a value to set";
      if (raw.through === undefined) return { type: "set_values", values: a.values };
      if (typeof raw.through !== "string" || !PROPERTY_ID_RE.test(raw.through)) return "through must be a relation property's id";
      return { type: "set_values", values: a.values, through: raw.through };
    }
    case "notify":
      return parseNotify(raw);
    case "slack": {
      if (typeof raw.destinationId !== "string" || !SLACK_DESTINATION_ID_RE.test(raw.destinationId)) return "destinationId must be a Slack channel's id";
      const message = text(raw.message, AUTOMATION_LIMITS.message);
      return message ? { type: "slack", destinationId: raw.destinationId, message } : `slack needs a message of at most ${AUTOMATION_LIMITS.message} characters`;
    }
    case "emit_event": {
      const label = text(raw.label, AUTOMATION_LIMITS.label);
      return label ? { type: "emit_event", label } : `emit_event needs a label of at most ${AUTOMATION_LIMITS.label} characters`;
    }
    default:
      return `unknown action "${String(raw.type)}"`;
  }
}

export function parseAutomationActions(raw: unknown): Parsed<AutomationAction[]> {
  const bad = (error: string): Parsed<never> => ({ ok: false, field: "actions", error });
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > AUTOMATION_LIMITS.actions) return bad(`Send 1 to ${AUTOMATION_LIMITS.actions} actions`);
  const out: AutomationAction[] = [];
  for (const [i, item] of (raw as unknown[]).entries()) {
    const a = parseAutomationAction(item);
    if (typeof a === "string") return bad(`Action ${i + 1}: ${a}`);
    out.push(a);
  }
  return { ok: true, value: out };
}

/**
 * An automation as sent, checked. With `partial`, fields left out stay out
 * (a PATCH); otherwise name, triggers and actions must be there.
 */
export function parseAutomation(raw: Record<string, unknown>, partial: boolean): Parsed<Partial<AutomationInput>> {
  const out: Partial<AutomationInput> = {};
  if (raw.name !== undefined || !partial) {
    const name = text(raw.name, AUTOMATION_LIMITS.name);
    if (!name) return { ok: false, field: "name", error: `Give it a name of at most ${AUTOMATION_LIMITS.name} characters` };
    out.name = name;
  }
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== "boolean") return { ok: false, field: "enabled", error: "Must be true or false" };
    out.enabled = raw.enabled;
  }
  if (raw.triggers !== undefined || !partial) {
    const t = parseTriggers(raw.triggers);
    if (!t.ok) return t;
    out.triggers = t.value;
  }
  if (raw.conditions !== undefined) {
    if (raw.conditions !== null && !isRecord(raw.conditions)) return { ok: false, field: "conditions", error: "Must be a filter or null" };
    out.conditions = raw.conditions as PropertyFilterGroup | null;
  }
  if (raw.actions !== undefined || !partial) {
    const a = parseAutomationActions(raw.actions);
    if (!a.ok) return a;
    out.actions = a.value;
  }
  if (JSON.stringify([out.triggers, out.conditions, out.actions]).length > AUTOMATION_LIMITS.bytes) {
    return { ok: false, field: "actions", error: `An automation takes at most ${AUTOMATION_LIMITS.bytes} characters` };
  }
  return { ok: true, value: out };
}
