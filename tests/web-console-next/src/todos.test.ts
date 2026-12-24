import { isLate, leftLabel, localDay, momentHash, nextDay, orderTodos, splitTodos, withAdded } from "@web-console-next/lib/todos";

const todo = (id: string, dueDay: string, doneAt: string | null = null, createdAt = "2026-12-16T08:00:00.000Z") => ({ id, dueDay, doneAt, createdAt });

describe("KG-27: to-dos on Home", () => {
  it("names the member's own day and the next one", () => {
    expect(localDay(new Date(2026, 11, 16, 23, 59))).toBe("2026-12-16");
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
    expect(nextDay("2026-02-28")).toBe("2026-03-01");
  });

  it("puts open ones first, oldest due first, then the ones done", () => {
    const list = orderTodos([todo("done", "2026-12-16", "2026-12-16T09:00:00Z"), todo("today", "2026-12-16"), todo("late", "2026-12-14")]);
    expect(list.map((t) => t.id)).toEqual(["late", "today", "done"]);
    expect(isLate(list[0]!, "2026-12-16")).toBe(true);
    expect(isLate(list[1]!, "2026-12-16")).toBe(false);
    expect(leftLabel(list)).toBe("2 left");
    expect(leftLabel([todo("d", "2026-12-16", "x")])).toBe("All done");
  });

  it("KE-5: today's and those finished, then the open ones for later, the undated last", () => {
    const at = (id: string, dueDay: string | null, doneAt: string | null = null) => ({ id, dueDay, doneAt, createdAt: "2026-12-16T08:00:00.000Z" });
    const { today, later } = splitTodos([at("undated", null), at("next", "2026-12-20"), at("today", "2026-12-16"), at("done", null, "2026-12-16T09:00:00Z"), at("late", "2026-12-01"), at("soon", "2026-12-17")], "2026-12-16");
    expect([today.map((t) => t.id), later.map((t) => t.id)]).toEqual([["late", "today", "done"], ["soon", "next", "undated"]]);
    expect(isLate(later[2]!, "2026-12-16")).toBe(false);
  });

  it("KE-5: one just saved is on the list once, whether or not the list was read again while it was", () => {
    const at = (id: string, doneAt: string | null = null, dueDay = "2026-12-16") => ({ id, dueDay, doneAt });
    const [a, saved] = [at("a"), at("saved")];
    expect(withAdded([a, at("new")], "new", saved)).toEqual([a, saved]);
    // Ticked, or moved to tomorrow, while it was being saved.
    expect(withAdded([a, at("new", "now", "2026-12-17")], "new", saved)).toEqual([a, at("saved", "now", "2026-12-17")]);
    expect(withAdded([a], "new", saved)).toEqual([a, saved]);
    expect(withAdded([saved, a, at("new")], "new", saved)).toEqual([a, saved]);
  });

  it("links a moment in the meeting the way Enhance's notes do", () => {
    expect(momentHash(41_000)).toBe("#t=00:41");
    expect(momentHash(6_723_000)).toBe("#t=112:03");
    expect(momentHash(null)).toBe("");
  });
});
