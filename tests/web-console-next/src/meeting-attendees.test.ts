import type { GetPageAccessResponse } from "@saas/contracts/pages";
import { attendeeRows, isGuestRow, sharedToast, shareLabel } from "@web-console-next/lib/meetings/attendees";

const members = [
  { userId: "usr_ada", name: "Ada", email: "Ada@work.example" },
  { userId: "usr_ben", name: "Ben", email: "ben@work.example" },
];
const event = {
  ownAddress: "me@home.example",
  attendees: [
    { name: "Me", email: "me@home.example" },
    { name: "Me too", email: "Self@work.example" },
    { name: null, email: "ADA@work.example" },
    { name: "B", email: "ben@work.example" },
    { name: " Gina  Guest ", email: "Gina@else.example" },
    { name: "Again", email: "gina@else.example" },
    { name: "Room 4", email: null },
    { name: null, email: "tom@else.example" },
  ],
};
type Access = Pick<GetPageAccessResponse, "entries" | "restricted">;
const entry = (principal: Record<string, unknown>) => ({ grantId: "grt_1", principal, role: "edit", from: "pg_1", fromTitle: "", inherited: false }) as unknown as Access["entries"][number];
const restricted = { pageId: "pg_1", title: "", inherited: false };
const rows = (access: Access, teamspaceId: string | null = null) => attendeeRows(event, "self@work.example", members, access, { teamspaceId });
const has = (access: Access, teamspaceId: string | null = null) => rows(access, teamspaceId).filter((r) => r.has).map((r) => r.email);

describe("who the notes can be shared with (KX-4)", () => {
  it("are the other people of the invite, once each, members as members", () => {
    expect(rows({ entries: [], restricted }).map((r) => [r.name, r.principal])).toEqual([
      ["Ada", { userId: "usr_ada" }],
      ["Ben", { userId: "usr_ben" }],
      ["Gina Guest", { email: "gina@else.example" }],
      [null, { email: "tom@else.example" }],
    ]);
    expect(rows({ entries: [], restricted }).filter(isGuestRow)).toHaveLength(2);
  });

  it("have it already by a grant of their own, or as the workspace's members do: a second one could only lower them", () => {
    expect(has({ entries: [entry({ userId: "usr_ben" }), entry({ email: "gina@else.example" })], restricted })).toEqual(["ben@work.example", "gina@else.example"]);
    expect(has({ entries: [], restricted: null })).toEqual(["ada@work.example", "ben@work.example"]);
    expect(has({ entries: [entry({ workspace: true })], restricted })).toEqual(["ada@work.example", "ben@work.example"]);
  });

  it("are not taken to have it in a teamspace: the app cannot tell who is in it", () => {
    expect(has({ entries: [], restricted: null }, "prj_1")).toEqual([]);
  });
});

it("says how many", () => {
  expect([0, 1, 3].map(shareLabel)).toEqual(["Save", "Share with 1 person", "Share with 3 people"]);
  expect([0, 1, 3].map(sharedToast)).toEqual(["Saved", "Shared with 1 person", "Shared with 3 people"]);
});
