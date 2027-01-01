import { changesLabel, dayEventsBody, eventsSignature, newSentences, othersLine, statusLine } from "@web-console-next/lib/day";

const ev = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  title: key,
  startsAt: "2026-12-16T10:30:00.000Z",
  endsAt: "2026-12-16T11:00:00.000Z",
  attendees: [{ self: true }, { self: false }, {}],
  ...extra,
});

describe("KG-28: the day on Home", () => {
  it("sends today's timed events the member did not decline, counting the others", () => {
    const body = dayEventsBody([ev("a"), ev("b", { allDay: true }), ev("c", { declined: true })]);
    expect(body).toEqual([{ key: "a", title: "a", startsAt: "2026-12-16T10:30:00.000Z", endsAt: "2026-12-16T11:00:00.000Z", others: 2 }]);
  });

  it("asks again when an event moves, not when the list is reordered", () => {
    const one = eventsSignature([ev("a"), ev("b")]);
    expect(eventsSignature([ev("b"), ev("a")])).toBe(one);
    expect(eventsSignature([ev("a", { startsAt: "2026-12-16T11:30:00.000Z" }), ev("b")])).not.toBe(one);
  });

  it("says when it was last brought up to date", () => {
    const now = new Date("2026-12-16T10:20:00.000Z");
    expect(statusLine("2026-12-16T10:19:30.000Z", now)).toBe("Updated just now");
    expect(statusLine(new Date(2026, 11, 16, 9, 5).toISOString(), now)).toBe("Up to date, last change 09:05");
    expect(statusLine(null, now)).toBe("");
  });

  it("counts changes after the first writing, and marks only new sentences", () => {
    expect(changesLabel(1)).toBe("What it read");
    expect(changesLabel(3)).toBe("2 changes today");
    expect([...newSentences(null, ["a", "b"])]).toEqual([]);
    expect([...newSentences(["a", "b"], ["a", "c"])]).toEqual([1]);
  });

  it("names who else is there, for the card of the next meeting on a phone (KZ-20)", () => {
    const at = (...names: string[]) => ({ attendees: [{ self: true, name: "Ada" }, ...names.map((name) => ({ name }))] });
    expect(othersLine(at("Asha Nair", "Tomás", "Linh Tran"))).toBe("Asha, Tomás and Linh");
    expect(othersLine(at("Asha", "Tomás", "Linh", "Priya"))).toBe("Asha, Tomás and 2 more");
    expect(othersLine({ attendees: [{ name: null, email: "tomas@example.com" }] })).toBe("tomas");
    expect(othersLine(at())).toBeNull();
    expect(othersLine(undefined)).toBeNull();
  });
});
