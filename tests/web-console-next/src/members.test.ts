import { isEmail, memberRows, ownerCount, pendingInvitations } from "@web-console-next/lib/members";

const member = (id: string, subjectId: string, role: string, joinedAt: string, status = "active") => ({
  id,
  subjectType: "user",
  subjectId,
  status,
  joinedAt,
  roles: [{ role, scopeKind: "organization" }],
});

const me = { id: "usr_me", email: "ada@example.com", displayName: "Ada Lovelace" };

describe("memberRows", () => {
  const members = [
    member("mem_2", "usr_b", "builder", "2026-03-01T00:00:00Z"),
    member("mem_1", "usr_me", "owner", "2026-01-01T00:00:00Z"),
    member("mem_3", "usr_a", "viewer", "2026-02-01T00:00:00Z"),
  ];

  it("puts the signed-in person first, then orders by when people joined", () => {
    expect(memberRows(members, me).map((r) => r.id)).toEqual(["mem_1", "mem_3", "mem_2"]);
  });

  it("names the signed-in person from their profile", () => {
    const [self] = memberRows(members, me);
    expect(self).toMatchObject({ name: "Ada Lovelace", detail: "ada@example.com", nameIsId: false, isSelf: true, role: "owner" });
  });

  it("uses the email as the name when the profile has no display name", () => {
    const [self] = memberRows(members, { ...me, displayName: null });
    expect(self).toMatchObject({ name: "ada@example.com", detail: null, isSelf: true });
  });

  it("shows everyone else by the id the API returned, and invents nothing", () => {
    const others = memberRows(members, me).slice(1);
    expect(others.map((r) => r.name)).toEqual(["usr_a", "usr_b"]);
    for (const row of others) expect(row).toMatchObject({ detail: null, nameIsId: true, isSelf: false });
  });

  it("does not take a service principal with the same id for the person", () => {
    const rows = memberRows([{ ...member("mem_9", "usr_me", "admin", "2026-01-01T00:00:00Z"), subjectType: "service_principal" }], me);
    expect(rows[0]!.isSelf).toBe(false);
  });

  it("leaves out members who are no longer active", () => {
    const rows = memberRows([...members, member("mem_4", "usr_gone", "viewer", "2026-01-15T00:00:00Z", "removed")], me);
    expect(rows.map((r) => r.id)).not.toContain("mem_4");
  });

  it("works before the profile has loaded", () => {
    expect(memberRows(members, null).every((r) => !r.isSelf && r.nameIsId)).toBe(true);
  });
});

describe("ownerCount", () => {
  it("counts the owners among the rows", () => {
    const rows = memberRows(
      [
        member("mem_1", "usr_me", "owner", "2026-01-01T00:00:00Z"),
        member("mem_2", "usr_b", "owner", "2026-01-02T00:00:00Z"),
        member("mem_3", "usr_c", "admin", "2026-01-03T00:00:00Z"),
      ],
      me,
    );
    expect(ownerCount(rows)).toBe(2);
  });
});

describe("pendingInvitations", () => {
  const inv = (id: string, status: string, createdAt: string) => ({
    id,
    email: `${id}@example.com`,
    role: "builder",
    status,
    createdAt,
  });

  it("keeps the ones still waiting, newest first", () => {
    const list = [
      inv("a", "pending", "2026-01-01T00:00:00Z"),
      inv("b", "accepted", "2026-01-02T00:00:00Z"),
      inv("c", "pending", "2026-01-03T00:00:00Z"),
      inv("d", "revoked", "2026-01-04T00:00:00Z"),
      inv("e", "expired", "2026-01-05T00:00:00Z"),
    ];
    expect(pendingInvitations(list).map((i) => i.id)).toEqual(["c", "a"]);
  });
});

describe("isEmail", () => {
  it("accepts an address and tolerates surrounding space", () => {
    expect(isEmail("ada@example.com")).toBe(true);
    expect(isEmail("  ada+notes@mail.example.co  ")).toBe(true);
  });
  it("refuses what is plainly not one", () => {
    for (const bad of ["", "ada", "ada@", "@example.com", "ada@example", "ada @example.com", "a@b@c.com"]) {
      expect(isEmail(bad)).toBe(false);
    }
  });
});
