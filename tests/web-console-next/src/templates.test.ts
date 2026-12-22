// KR-7: the app's template logic — the ⋯ menu's check, the "New page" menu's
// rows, the list after a mark, and what a failed use says.

import type { PublicTemplate } from "@saas/contracts/templates";
import {
  EMPTY_PAGE_LABEL,
  USE_AS_TEMPLATE_LABEL,
  isTemplate,
  templateMenuRows,
  templateToast,
  templateUseError,
  withTemplateMark,
} from "@web-console-next/lib/templates";

function template(id: string, title: string, icon: string | null = null): PublicTemplate {
  return { id, title, icon, kind: "page", markedAt: "2026-12-22T00:00:00.000Z", markedBy: "usr_1" };
}

describe("templates in the app (KR-7)", () => {
  it("names the menu rows as the design does", () => {
    expect(USE_AS_TEMPLATE_LABEL).toBe("Use as template");
    expect(EMPTY_PAGE_LABEL).toBe("Empty page");
  });

  it("knows whether a page is marked", () => {
    const list = [template("pg_a", "Weekly")];
    expect(isTemplate(list, "pg_a")).toBe(true);
    expect(isTemplate(list, "pg_b")).toBe(false);
    expect(isTemplate(undefined, "pg_a")).toBe(false);
  });

  it("lists templates by title, accents and case ignored, untitled last, ties by id", () => {
    const rows = templateMenuRows([
      template("pg_3", "zebra"),
      template("pg_2", ""),
      template("pg_1", "Écrire", "✍️"),
      template("pg_5", "apple", "  "),
      template("pg_4", "Apple"),
    ]);
    expect(rows.map((r) => [r.id, r.title, r.icon])).toEqual([
      ["pg_4", "Apple", null],
      ["pg_5", "apple", null],
      ["pg_1", "Écrire", "✍️"],
      ["pg_3", "zebra", null],
      ["pg_2", "Untitled", null],
    ]);
    expect(templateMenuRows(undefined)).toEqual([]);
  });

  it("shows a mark or an unmark at once", () => {
    const now = new Date("2026-12-22T10:00:00.000Z");
    const page = { id: "pg_new", title: "Retro", icon: "🔁", kind: "page" };
    const marked = withTemplateMark([template("pg_a", "Weekly")], page, true, now, "usr_9");
    expect(marked.map((t) => t.id)).toEqual(["pg_new", "pg_a"]);
    expect(marked[0]).toEqual({ id: "pg_new", title: "Retro", icon: "🔁", kind: "page", markedAt: now.toISOString(), markedBy: "usr_9" });
    // Marking twice keeps one row; unmarking removes it.
    expect(withTemplateMark(marked, page, true, now, "usr_9").filter((t) => t.id === "pg_new")).toHaveLength(1);
    expect(withTemplateMark(marked, page, false, now, "usr_9").map((t) => t.id)).toEqual(["pg_a"]);
    expect(withTemplateMark(undefined, page, false, now, "usr_9")).toEqual([]);
  });

  it("says what happened", () => {
    expect(templateToast(true)).toBe("Marked as a template");
    expect(templateToast(false)).toBe("No longer a template");
    expect(templateUseError(413)).toMatch(/more than 200 pages/);
    expect(templateUseError(404)).toMatch(/no longer available/);
    expect(templateUseError(undefined)).toBe("Couldn't create the page from that template");
  });
});
