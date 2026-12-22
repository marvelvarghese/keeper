import { parseTriggers, type AutomationAction, type PublicAutomation, type PublicAutomationRun } from "@saas/contracts/automations";
import type { PublicDatabase, PublicProperty } from "@saas/contracts/databases";
import {
  actionWords,
  canRetry,
  conditionProperties,
  draftOf,
  hasPullRequests,
  insertAt,
  messageTokens,
  newAction,
  newDraft,
  redefines,
  runDetail,
  settableProperties,
  statusLine,
  suggestedName,
  toInput,
  triggerProperties,
  triggerWords,
  unsettled,
  type AutomationDraft,
} from "@web-console-next/lib/automations";
import { githubWords } from "@web-console-next/lib/github-links";

const id = (n: number) => `prop_${String(n).padStart(32, "0")}`;
const prop = (n: number, name: string, type: PublicProperty["type"], config: PublicProperty["config"] = {}) => ({ id: id(n), name, type, config, position: String(n) }) as unknown as PublicProperty;
const DONE = `opt_${"d".repeat(32)}`;
const TODO = `opt_${"a".repeat(32)}`;
const ADA = `usr_${"1".repeat(32)}`;
const STATUS = prop(1, "Status", "status", { options: [{ id: TODO, name: "To do", color: "gray", group: "To-do" }, { id: DONE, name: "Done", color: "green", group: "Complete" }] } as never);
const COMPLETED = prop(2, "Completed on", "date");
const ASSIGNEE = prop(3, "Assignee", "person");
const TOTAL = prop(4, "Total", "formula", { resultType: "number" } as never);
const MADE = prop(5, "Created", "created_time");
const LINK = prop(6, "Project", "relation");
const FILES = prop(7, "Files", "files");
const properties = [STATUS, COMPLETED, ASSIGNEE, TOTAL, MADE, LINK, FILES];
const database = { id: `pg_${"0".repeat(32)}`, title: "Tasks", properties, views: [] } as unknown as PublicDatabase;
const people = new Map([[ADA, "Ada"]]);

const whenDone: AutomationDraft = {
  name: "",
  triggers: [{ type: "property.changed", propertyId: STATUS.id, to: DONE }],
  filter: { mode: "and", items: [] },
  actions: [
    { type: "set_values", values: { [COMPLETED.id]: "@today" } },
    { type: "notify", to: { personPropertyId: ASSIGNEE.id }, message: "{{row.title}} is done" },
  ],
};

describe("automation builder (KU-5)", () => {
  it("starts from the status being done, or from a new row where there is no status", () => {
    expect(newDraft(properties).triggers).toEqual(whenDone.triggers);
    expect(newDraft([COMPLETED]).triggers).toEqual([{ type: "row.created" }]);
  });

  it("offers each block only the properties it can use", () => {
    expect(triggerProperties(properties).map((p) => p.name)).toEqual(["Status", "Completed on", "Assignee", "Project", "Files"]);
    expect(settableProperties(properties).map((p) => p.name)).toEqual(["Status", "Completed on", "Assignee"]);
    expect(conditionProperties(properties).map((p) => p.name)).not.toContain("Total");
    expect(conditionProperties(properties).map((p) => p.name)).toContain("Created");
  });

  it("reads as sentences", () => {
    expect(triggerWords(properties, whenDone.triggers[0]!, people)).toBe("Status becomes Done");
    expect(triggerWords(properties, { type: "property.changed", propertyId: STATUS.id }, people)).toBe("Status changes");
    expect(triggerWords(properties, { type: "property.changed", propertyId: STATUS.id, to: null }, people)).toBe("Status becomes empty");
    expect(whenDone.actions.map((a) => actionWords(a, properties, people))).toEqual(["set Completed on to today", "notify Assignee"]);
    expect(actionWords({ type: "notify", to: { userIds: [ADA] }, message: "x" }, properties, people)).toBe("notify Ada");
    expect(actionWords({ type: "set_values", values: { [ASSIGNEE.id]: ["@trigger.actor"] as never } }, properties, people)).toBe("set Assignee to whoever changed it");
  });

  it("saves what was built, named by what it does when nobody named it", () => {
    const read = toInput(whenDone, database, people);
    expect(read).toEqual({ ok: true, input: { name: "Status becomes Done", triggers: whenDone.triggers, conditions: null, actions: whenDone.actions } });
    const named = toInput({ ...whenDone, name: "  Close out " }, database, people);
    expect(named.ok && named.input.name).toBe("Close out");
  });

  it("keeps a suggested name within what is accepted", () => {
    const long = Array.from({ length: 5 }, () => ({ type: "property.changed" as const, propertyId: STATUS.id, to: DONE }));
    const wide = [prop(1, "A status with a rather long name", "status", STATUS.config)];
    expect(suggestedName({ triggers: long }, wide, people).length).toBe(100);
  });

  it.each<[string, Partial<AutomationDraft>, string]>([
    ["no action", { actions: [] }, "Add something for it to do"],
    ["an empty condition", { filter: { mode: "and", items: [{ property: STATUS.id, op: "is" }] } }, "Finish or remove the empty condition"],
    ["a condition on a deleted property", { filter: { mode: "and", items: [{ property: id(99), op: "is", value: "x" }] } }, "Finish or remove the empty condition"],
    ["no value to set", { actions: [{ type: "set_values", values: {} }] }, "Choose a value to set"],
    ["nobody to notify", { actions: [{ type: "notify", to: {}, message: "x" }] }, "Choose who to notify"],
    ["no message", { actions: [{ type: "notify", to: { userIds: [ADA] }, message: "  " }] }, "Write the message"],
    ["no database", { actions: [{ type: "add_row", databaseId: "", values: {} }] }, "Choose the database to add a row to"],
    ["no event name", { actions: [{ type: "emit_event", label: "" }] }, "Name the event"],
  ])("says what is missing: %s", (_name, change, problem) => {
    expect(toInput({ ...whenDone, ...change }, database, people)).toEqual({ ok: false, problem });
  });

  const saved = { id: "aut_1", databaseId: database.id, name: "Done", enabled: true, disabledReason: null, triggers: whenDone.triggers, conditions: null, actions: whenDone.actions, author: ADA, createdAt: "", updatedAt: "", lastRunAt: null, lastRunStatus: null } as PublicAutomation;

  it("opens a saved one unchanged, and a new name alone doesn't redefine it", () => {
    const same = toInput({ ...draftOf(saved), name: "Another name" }, database, people);
    expect(same.ok && redefines(saved, same.input)).toBe(false);
    const other = toInput({ ...draftOf(saved), actions: whenDone.actions.slice(0, 1) }, database, people);
    expect(other.ok && redefines(saved, other.input)).toBe(true);
  });

  it("says how the last run went, and why it is off", () => {
    const ago = () => "5m ago";
    const line = (a: Partial<PublicAutomation>) => statusLine({ ...saved, ...a }, ago);
    expect(line({})).toBe("Hasn't run yet");
    expect(line({ lastRunAt: "x", lastRunStatus: "succeeded" })).toBe("Ran 5m ago");
    expect(line({ lastRunAt: "x", lastRunStatus: "failed" })).toBe("Failed 5m ago");
    expect(line({ lastRunStatus: "queued" })).toBe("Running");
    expect(line({ enabled: false, disabledReason: "off" })).toBe("Off");
    expect(line({ enabled: false, disabledReason: "property_changed", lastRunAt: "x", lastRunStatus: "failed" })).toBe("Turned off: a property it uses was deleted");
  });

  it("offers Retry for a failed or skipped run, with the error it had", () => {
    const run = { id: "arn_1", status: "failed", row: null, attempts: 3, nextAttemptAt: null, error: "No access", createdAt: "", finishedAt: "" } as PublicAutomationRun;
    expect([run, { ...run, status: "skipped" }, { ...run, status: "succeeded" }, { ...run, status: "queued" }].map((r) => canRetry(r as PublicAutomationRun))).toEqual([true, true, false, false]);
    expect(runDetail(run, () => "9:00")).toBe("No access");
    expect(runDetail({ ...run, status: "queued", nextAttemptAt: "x" }, () => "9:00")).toBe("No access. Next try at 9:00");
    expect(unsettled(["succeeded", "queued"])).toBe(true);
    expect(unsettled(["failed", null])).toBe(false);
  });

  it("puts a token where the caret is", () => {
    expect(insertAt("Task  is done", "{{row.title}}", 5, 5)).toEqual({ text: "Task {{row.title}} is done", caret: 18 });
    expect(insertAt("abc", "{{x}}", 0, 3)).toEqual({ text: "{{x}}", caret: 5 });
    const tokens = messageTokens([...properties, prop(8, "Odd } name", "text")]).map((t) => t.token);
    expect(tokens).toContain("{{prop:Assignee}}");
    expect(tokens).not.toContain("{{prop:Odd } name}}");
  });

  it("notifies the person property when there is one", () => {
    expect(newAction("notify", properties)).toEqual({ type: "notify", to: { personPropertyId: ASSIGNEE.id }, message: "{{row.title}}" } satisfies AutomationAction);
    expect(newAction("notify", [STATUS])).toEqual({ type: "notify", to: {}, message: "{{row.title}}" });
  });
});

describe("posting to Slack (KU-6)", () => {
  const slack = (destinationId: string, message = "{{row.title}}"): AutomationDraft => ({ ...whenDone, actions: [{ type: "slack", destinationId, message }] });
  it("needs a channel and a message", () => {
    expect(newAction("slack", properties)).toEqual({ type: "slack", destinationId: "", message: "{{row.title}}" });
    expect(toInput(slack(""), database, people)).toEqual({ ok: false, problem: "Choose the Slack channel" });
    expect(toInput(slack(`slk_${"1".repeat(32)}`, " "), database, people)).toEqual({ ok: false, problem: "Write the message" });
    expect(toInput(slack(`slk_${"1".repeat(32)}`), database, people)).toMatchObject({ ok: true });
  });
});

describe("pull requests (KU-7)", () => {
  const URL_PROP = prop(8, "PR", "url");
  const merged = { type: "property.changed", propertyId: "github.state", to: "merged" } as const;

  it("a trigger on one reads as a sentence, and can be saved", () => {
    expect(triggerWords([URL_PROP], merged, people)).toBe("its pull request becomes merged");
    expect(triggerWords([URL_PROP], { type: "property.changed", propertyId: "github.state" }, people)).toBe("its pull request changes");
    expect(hasPullRequests(properties)).toBe(false);
    expect(hasPullRequests([...properties, URL_PROP])).toBe(true);
    const saved = toInput({ ...whenDone, triggers: [merged] }, database, people);
    expect(saved).toMatchObject({ ok: true, input: { triggers: [merged] } });
    expect(parseTriggers([{ ...merged, to: "reviewed" }])).toMatchObject({ ok: false });
  });

  it("the chip says everything it shows, and checks only while they matter", () => {
    const link = { number: 7, title: "Add a cart", state: "open", checks: "failure" } as const;
    expect(githubWords(link)).toBe("Add a cart #7, Open, checks failed");
    expect(githubWords({ ...link, state: "merged" })).toBe("Add a cart #7, Merged");
    expect(githubWords({ ...link, title: "", checks: null })).toBe("Pull request #7, Open");
  });
});
