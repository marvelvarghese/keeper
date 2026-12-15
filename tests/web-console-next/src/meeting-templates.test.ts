// KG-8: the template picker's order and value, the Settings form's checks and
// messages, who may manage templates, and what Enhance's unknown_template means.

import {
  canAddTemplate,
  DEFAULT_MEETING_TEMPLATE_ID,
  MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH,
  MEETING_TEMPLATE_NAME_MAX_LENGTH,
  MEETING_TEMPLATES_MAX_PER_WORKSPACE,
  NEW_TEMPLATE_INSTRUCTIONS,
  orderTemplates,
  pickerValue,
  templateChanges,
  templateDraftErrors,
  templateErrorMessage,
  templateSections,
  workspaceTemplates,
} from "@web-console-next/lib/meetings/templates";
import { enhanceOutcome } from "@web-console-next/lib/meetings/meeting-flow";
import { canManageMeetingTemplates } from "@web-console-next/lib/roles";

const general = { id: "builtin:general", name: "General", builtIn: true };
const standup = { id: "builtin:standup", name: "Standup", builtIn: true };
const retro = { id: "tpl_0123456789abcdef0123456789abcdef", name: "Retro", builtIn: false };
const board = { id: "tpl_fedcba9876543210fedcba9876543210", name: "Board", builtIn: false };

describe("the template picker", () => {
  it("lists the built-ins first, then the workspace's, each in the server's order", () => {
    expect(orderTemplates([retro, general, board, standup]).map((t) => t.id)).toEqual([
      general.id,
      standup.id,
      retro.id,
      board.id,
    ]);
  });

  it("shows the meeting's template while the workspace has it, else General", () => {
    const all = [general, standup, retro];
    expect(pickerValue(null, all)).toBe(DEFAULT_MEETING_TEMPLATE_ID);
    expect(pickerValue(standup.id, all)).toBe(standup.id);
    expect(pickerValue(retro.id, all)).toBe(retro.id);
    // Deleted since: not offered, so General.
    expect(pickerValue(board.id, all)).toBe(DEFAULT_MEETING_TEMPLATE_ID);
  });
});

describe("Settings → meeting templates", () => {
  it("only owners and admins manage them", () => {
    expect(canManageMeetingTemplates("owner")).toBe(true);
    expect(canManageMeetingTemplates("admin")).toBe(true);
    for (const role of ["builder", "viewer", "billing_admin", null, undefined]) {
      expect(canManageMeetingTemplates(role)).toBe(false);
    }
  });

  it("lists the workspace's own and stops adding at the limit", () => {
    expect(workspaceTemplates([general, retro, standup, board])).toEqual([retro, board]);
    const full = Array.from({ length: MEETING_TEMPLATES_MAX_PER_WORKSPACE }, (_, i) => ({ ...retro, id: `tpl_${i}` }));
    expect(canAddTemplate([general, ...full.slice(1)])).toBe(true);
    expect(canAddTemplate([general, ...full])).toBe(false);
  });

  it("reads a template's sections from its ## headings", () => {
    expect(templateSections("## Went well\nx\n\n### Not this\n## To improve ##\ny\n#No")).toEqual(["Went well", "To improve"]);
    expect(templateSections(NEW_TEMPLATE_INSTRUCTIONS)).toEqual(["Highlights", "Follow-ups"]);
    expect(templateSections("no headings")).toEqual([]);
  });

  it("checks the form as the server does", () => {
    expect(templateDraftErrors({ name: "Retro", instructions: "## A" })).toEqual({});
    expect(templateDraftErrors({ name: "  ", instructions: "" })).toEqual({
      name: "Give the template a name.",
      instructions: "Say which sections the notes should have.",
    });
    expect(templateDraftErrors({ name: "x".repeat(MEETING_TEMPLATE_NAME_MAX_LENGTH + 1), instructions: "y" }).name).toMatch(/at most 80/);
    expect(
      templateDraftErrors({ name: "x", instructions: "y".repeat(MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH + 1) }).instructions,
    ).toMatch(/at most 8000/);
    // Trimmed before counting.
    expect(templateDraftErrors({ name: ` ${"x".repeat(MEETING_TEMPLATE_NAME_MAX_LENGTH)} `, instructions: "y" })).toEqual({});
  });

  it("sends only what an edit changed, trimmed", () => {
    const saved = { name: "Retro", instructions: "## A" };
    expect(templateChanges(saved, { name: " Retro ", instructions: "## A\n" })).toBeNull();
    expect(templateChanges(saved, { name: "Sprint retro", instructions: "## A" })).toEqual({ name: "Sprint retro" });
    expect(templateChanges(saved, { name: "Retro", instructions: "## B " })).toEqual({ instructions: "## B" });
  });

  it("says what went wrong", () => {
    expect(templateErrorMessage({ code: "template_limit_reached" }, "add")).toMatch(/50 templates/);
    expect(templateErrorMessage({ code: "not_found" }, "add")).toMatch(/owners and admins/);
    expect(templateErrorMessage({ code: "not_found" }, "save")).toMatch(/gone/);
    expect(templateErrorMessage({ code: "rate_limited" }, "delete")).toMatch(/Too many/);
    expect(templateErrorMessage(new Error("x"), "delete")).toBe("Couldn't delete the template");
    expect(templateErrorMessage(null, "save")).toBe("Couldn't save the template");
  });
});

describe("Enhance and a deleted template", () => {
  it("unknown_template is said once, with no retry", () => {
    expect(enhanceOutcome({ code: "unknown_template", status: 422 })).toEqual({
      kind: "message",
      text: "That template was deleted. Pick another one.",
      retry: false,
    });
  });
});
