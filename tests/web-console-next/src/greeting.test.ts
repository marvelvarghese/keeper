import { firstNameOf, formatToday, greetingForHour, greetingLine } from "@web-console-next/lib/greeting";

describe("greetingForHour", () => {
  it("is morning from 05:00 to 11:59", () => {
    for (const h of [5, 8, 11]) expect(greetingForHour(h)).toBe("Good morning");
  });
  it("is afternoon from 12:00 to 17:59", () => {
    for (const h of [12, 15, 17]) expect(greetingForHour(h)).toBe("Good afternoon");
  });
  it("is evening from 18:00 through the night", () => {
    for (const h of [18, 21, 23, 0, 3, 4]) expect(greetingForHour(h)).toBe("Good evening");
  });
});

describe("firstNameOf", () => {
  it("is the first word of the display name", () => {
    expect(firstNameOf({ displayName: "Ada Lovelace", email: "ada@example.com" })).toBe("Ada");
    expect(firstNameOf({ displayName: "  Grace   Hopper ", email: "g@example.com" })).toBe("Grace");
  });
  it("falls back to the email's local part, without a +tag", () => {
    expect(firstNameOf({ displayName: null, email: "ada@example.com" })).toBe("ada");
    expect(firstNameOf({ displayName: "   ", email: "ada.lovelace@example.com" })).toBe("ada.lovelace");
    expect(firstNameOf({ email: "keeper-ui-test+a1b2@example.com" })).toBe("keeper-ui-test");
  });
  it("is empty when there is nothing to go on", () => {
    expect(firstNameOf(null)).toBe("");
    expect(firstNameOf({ displayName: null, email: "" })).toBe("");
  });
});

describe("greetingLine", () => {
  it("joins the greeting and the name", () => {
    expect(greetingLine(9, { displayName: "Ada Lovelace", email: "ada@example.com" })).toBe("Good morning, Ada");
    expect(greetingLine(14, { displayName: null, email: "ada@example.com" })).toBe("Good afternoon, ada");
  });
  it("leaves the comma off when there is no name", () => {
    expect(greetingLine(20, null)).toBe("Good evening");
  });
});

describe("formatToday", () => {
  it("writes the weekday, month and day out", () => {
    expect(formatToday(new Date(2026, 11, 10, 9, 0), "en-US")).toBe("Thursday, December 10");
  });
});
