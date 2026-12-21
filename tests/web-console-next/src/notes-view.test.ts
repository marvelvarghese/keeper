import { firstPresentBlock, lastEnhancedRun, notesViewCss, parseNotesView } from "@web-console-next/lib/meetings/notes-view";
import type { PublicEnhanceRun } from "@saas/contracts/meetings";

const run = (over: Partial<PublicEnhanceRun>): PublicEnhanceRun => ({
  id: "enh_1",
  meetingId: "mtg_1",
  state: "succeeded",
  model: null,
  inputTokens: 0,
  outputTokens: 0,
  pageVersion: null,
  blockIds: ["h", "a", "b"],
  templateId: null,
  error: null,
  createdBy: "usr_1",
  createdAt: "2026-12-21T12:00:00.000Z",
  updatedAt: "2026-12-21T12:00:00.000Z",
  ...over,
});

describe("KP-16: the Enhanced / My notes switch", () => {
  it("takes the newest run that wrote blocks", () => {
    expect(lastEnhancedRun(undefined)).toBeNull();
    expect(lastEnhancedRun([run({ state: "failed", blockIds: [] }), run({ id: "enh_2" })])?.id).toBe("enh_2");
    expect(lastEnhancedRun([run({ state: "running", blockIds: [] })])).toBeNull();
  });

  it("finds the first of the run's blocks still on the page", () => {
    expect(firstPresentBlock(["h", "a", "b"], (id) => id !== "h")).toBe("a");
    expect(firstPresentBlock(["h"], () => false)).toBeNull();
  });

  it("remembers My notes, and shows Enhanced otherwise", () => {
    expect(parseNotesView("mine")).toBe("mine");
    expect(parseNotesView(null)).toBe("enhanced");
    expect(parseNotesView("junk")).toBe("enhanced");
  });

  it("on Enhanced hides the top-level blocks before the section", () => {
    expect(notesViewCss("[s]", "enhanced", ["h", "a"], "h")).toBe(
      '[s] .bn-editor > .bn-block-group > .bn-block-outer:has(~ .bn-block-outer[data-id="h"]){display:none}',
    );
  });

  it("on My notes hides only the blocks the run wrote", () => {
    expect(notesViewCss("[s]", "mine", ["h", "a"], "h")).toBe(
      '[s] .bn-editor > .bn-block-group > .bn-block-outer[data-id="h"],[s] .bn-editor > .bn-block-group > .bn-block-outer[data-id="a"]{display:none}',
    );
  });

  it("quotes an id safely", () => {
    expect(notesViewCss("[s]", "mine", ['x"y'], 'x"y')).toContain('[data-id="x\\"y"]');
  });
});
