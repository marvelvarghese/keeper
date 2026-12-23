import { meetingCalendarEvent } from "@web-console-next/lib/calendar";
import { seriesLine } from "@web-console-next/lib/meetings/series";

const place = (title: string, others = false) => ({ pageId: "pg_1", teamspaceId: null, title, others });
const base = { title: "Weekly sync", here: null, place: null };

describe("where a series is filed (KX-5)", () => {
  it("is offered once a meeting was put somewhere, saying first who else can read there", () => {
    expect(seriesLine({ ...base, state: "none", here: place("Team notes", true) })).toEqual({
      kind: "offer", placeId: "pg_1", text: "File every “Weekly sync” in “Team notes”?", more: "Everyone who can open “Team notes” can read them.", others: true,
    });
    expect(seriesLine({ ...base, state: "none", here: place("Mine") })).toMatchObject({ more: null, others: false });
    expect(seriesLine({ ...base, state: "elsewhere", here: place("New"), place: place("Old") })!.text).toContain("New");
    expect(seriesLine({ ...base, state: "gone", here: place("New") })!.kind).toBe("offer");
  });

  it("is said to be gone where the meeting stayed at the top", () => {
    expect(seriesLine({ ...base, state: "gone" })!.kind).toBe("gone");
  });

  it("is asked about again where others can read now", () => {
    expect(seriesLine({ ...base, state: "shared", place: place("Mine", true) })).toEqual({
      kind: "shared", text: "Other people can read in “Mine” now, so this “Weekly sync” stayed here. File every one there anyway?", more: "Everyone who can open “Mine” can read them.",
    });
  });

  it("says nothing otherwise", () => {
    expect(seriesLine(null)).toBeNull();
    expect(seriesLine({ ...base, state: "none" })).toBeNull();
    expect(seriesLine({ ...base, state: "here", here: place("A"), place: place("A") })).toBeNull();
    expect(seriesLine({ ...base, state: "elsewhere", place: place("A") })).toBeNull();
  });
});

it("a meeting keeps the series of its event, and none of a single one", () => {
  const event = { provider: "google", id: "a_1", key: "google:a_1", title: "T", startsAt: "2026-12-23T10:00:00Z", endsAt: "2026-12-23T11:00:00Z", allDay: false, attendees: [], conferenceUrl: null, location: null, declined: false } as const;
  expect(meetingCalendarEvent({ ...event, attendees: [], seriesId: "a" }).seriesId).toBe("a");
  expect("seriesId" in meetingCalendarEvent({ ...event, attendees: [], seriesId: null })).toBe(false);
});
