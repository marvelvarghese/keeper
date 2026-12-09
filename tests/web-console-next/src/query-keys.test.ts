import { qk } from "@web-console-next/lib/query-keys";

describe("query cache keys (qk)", () => {
  it("produces a stable, equal key for the same resource+scope", () => {
    expect(qk.members("org_1")).toEqual(qk.members("org_1"));
    expect(qk.workspaces()).toEqual(qk.workspaces());
    expect(qk.profile()).toEqual(qk.profile());
  });

  it("scopes keys by workspace so two workspaces never share a cache entry", () => {
    expect(qk.members("org_1")).not.toEqual(qk.members("org_2"));
    expect(qk.invitations("org_1")).not.toEqual(qk.invitations("org_2"));
  });

  it("never collides across resources sharing the same scope id", () => {
    const org = "org_1";
    const keys = [qk.workspaces(), qk.profile(), qk.members(org), qk.invitations(org)].map((k) =>
      JSON.stringify(k),
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("holds only what the app reads", () => {
    expect(Object.keys(qk).sort()).toEqual(["invitations", "members", "profile", "workspaces"]);
  });
});
