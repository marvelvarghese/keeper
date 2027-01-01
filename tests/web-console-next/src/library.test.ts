import {
  allShownSelected,
  filterLibrary,
  ownerName,
  selectionLabel,
  toggleAllShown,
  toggleSelected,
  trashedLabel,
  isServerOrder,
  orderAfter,
  orderRows,
} from "@web-console-next/lib/library";
import { screenTitle } from "@web-console-next/lib/nav";
import { workspacePagesPath } from "@web-console-next/lib/routes";

const rows = [
  { id: "pg_a", title: "Q1 roadmap" },
  { id: "pg_b", title: "Weekly sync" },
  { id: "pg_c", title: "Roadmap notes" },
];
const meetings = new Set(["pg_b"]);

describe("KG-23: the library", () => {
  it("keeps pages, meetings or everything, and matches the title without case", () => {
    expect(filterLibrary(rows, { filter: "all", text: "", meetingPageIds: meetings }).map((r) => r.id)).toEqual([
      "pg_a",
      "pg_b",
      "pg_c",
    ]);
    expect(filterLibrary(rows, { filter: "pages", text: "", meetingPageIds: meetings }).map((r) => r.id)).toEqual([
      "pg_a",
      "pg_c",
    ]);
    expect(filterLibrary(rows, { filter: "meetings", text: "", meetingPageIds: meetings }).map((r) => r.id)).toEqual([
      "pg_b",
    ]);
    expect(filterLibrary(rows, { filter: "all", text: "  ROADMAP ", meetingPageIds: meetings }).map((r) => r.id)).toEqual([
      "pg_a",
      "pg_c",
    ]);
  });

  it("names the owner: you, their name, their email, or someone", () => {
    const members = [
      { subjectId: "usr_1", displayName: "Priya", email: "p@x.dev" },
      { subjectId: "usr_2", displayName: " ", email: "jonah@x.dev" },
    ];
    expect(ownerName("usr_9", members, "usr_9")).toBe("You");
    expect(ownerName("usr_1", members, "usr_9")).toBe("Priya");
    expect(ownerName("usr_2", members, null)).toBe("jonah@x.dev");
    expect(ownerName("usr_3", members, null)).toBe("Someone");
  });

  it("selects one row, all shown rows, and clears them again", () => {
    let selected = toggleSelected(new Set(), "pg_a");
    expect([...selected]).toEqual(["pg_a"]);
    expect(allShownSelected(selected, ["pg_a", "pg_c"])).toBe(false);
    selected = toggleAllShown(selected, ["pg_a", "pg_c"]);
    expect(allShownSelected(selected, ["pg_a", "pg_c"])).toBe(true);
    selected = toggleAllShown(selected, ["pg_a", "pg_c"]);
    expect(selected.size).toBe(0);
    expect(allShownSelected(new Set(), [])).toBe(false);
    expect(toggleSelected(new Set(["pg_a"]), "pg_a").size).toBe(0);
  });

  it("words the selection and the toast", () => {
    expect(selectionLabel(1)).toBe("1 page selected");
    expect(selectionLabel(3)).toBe("3 pages selected");
    expect(trashedLabel(2)).toBe("Moved 2 pages to the trash");
  });

  it("lives at /w/<slug>/pages and the top bar calls it All pages", () => {
    expect(workspacePagesPath("acme")).toBe("/w/acme/pages");
    expect(screenTitle("/w/acme/pages")).toBe("All pages");
  });
});

describe("the order of the table (KL-4)", () => {
  const row = (id: string, title: string, under: string, createdBy: string, day: number) => ({ id, title, createdBy, updatedAt: `2026-12-0${day}T10:00:00.000Z`, root: under ? { id: `r-${under}`, title: under } : { id, title } });
  const rows = [row("1", "Notes 10", "Work", "u2", 3), row("2", "notes 2", "", "u1", 2), row("3", "Plans", "Home", "u2", 1)];
  const owner = (r: { createdBy: string }) => (r.createdBy === "u1" ? "Ada" : "You");
  const ids = (order: Parameters<typeof orderRows>[1]) => orderRows(rows, order, owner).map((r) => r.id);

  it("leaves the two orders the server sends as they came", () => {
    expect(isServerOrder({ column: "edited", dir: "down" })).toBe(true);
    expect(isServerOrder({ column: "title", dir: "up" })).toBe(true);
    expect(isServerOrder({ column: "title", dir: "down" })).toBe(false);
    expect(ids({ column: "title", dir: "up" })).toEqual(["1", "2", "3"]);
  });

  it("puts the others in order: a page at the top level first, numbers as numbers", () => {
    expect(ids({ column: "section", dir: "up" })).toEqual(["2", "3", "1"]);
    expect(ids({ column: "owner", dir: "up" })).toEqual(["2", "1", "3"]);
    expect(ids({ column: "title", dir: "down" })).toEqual(["3", "1", "2"]);
    expect(ids({ column: "edited", dir: "up" })).toEqual(["3", "2", "1"]);
  });

  it("turns round on a second press", () => {
    const edited = { column: "edited", dir: "down" } as const;
    expect(orderAfter(edited, "edited")).toEqual({ column: "edited", dir: "up" });
    expect(orderAfter(edited, "section")).toEqual({ column: "section", dir: "up" });
    expect(orderAfter({ column: "title", dir: "up" }, "edited")).toEqual(edited);
  });
});
