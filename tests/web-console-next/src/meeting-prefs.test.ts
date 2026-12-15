import { acceptedOthers, shouldRecord, templateFor } from "@web-console-next/lib/meeting-prefs";

const me = { self: true, response: "accepted" };
const priya = { self: false, response: "accepted" };
const jonah = { self: false, response: "needs_action" };

describe("KG-25: recording on its own, and the template", () => {
  it("counts only other people who accepted", () => {
    expect(acceptedOthers([me, priya, jonah])).toBe(1);
    expect(acceptedOthers([me, jonah])).toBe(0);
  });

  it("follows the event's own choice first, else the member's rule", () => {
    const rule = { autoRecord: "accepted" as const, defaultTemplateId: null };
    const off = { autoRecord: "off" as const, defaultTemplateId: null };
    expect(shouldRecord({ attendees: [me, priya] }, rule, null)).toBe(true);
    expect(shouldRecord({ attendees: [me, jonah] }, rule, null)).toBe(false);
    expect(shouldRecord({ attendees: [me, priya] }, off, null)).toBe(false);
    expect(shouldRecord({ attendees: [me, priya] }, rule, { autoRecord: false, templateId: null })).toBe(false);
    expect(shouldRecord({ attendees: [me] }, off, { autoRecord: true, templateId: null })).toBe(true);
    expect(shouldRecord({ attendees: [me, priya] }, null, { autoRecord: null, templateId: "builtin:standup" })).toBe(false);
  });

  it("takes the event's template, then the default, then General (null)", () => {
    const prefs = { autoRecord: "off" as const, defaultTemplateId: "builtin:standup" };
    expect(templateFor(prefs, { autoRecord: null, templateId: "tpl_1" })).toBe("tpl_1");
    expect(templateFor(prefs, null)).toBe("builtin:standup");
    expect(templateFor(null, null)).toBeNull();
  });
});
