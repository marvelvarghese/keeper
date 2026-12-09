import {
  WORKSPACE_NAME_MAX,
  suffixedWorkspaceSlug,
  workspaceAddress,
  workspaceInitial,
  workspaceNameValue,
} from "@web-console-next/lib/workspace";

// Membership's rule for an organization slug (create-organization.ts).
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

describe("workspaceInitial", () => {
  it("is the first letter or digit, upper-cased", () => {
    expect(workspaceInitial("acme")).toBe("A");
    expect(workspaceInitial("  ada's workspace")).toBe("A");
    expect(workspaceInitial("42 North")).toBe("4");
    expect(workspaceInitial("«Élan»")).toBe("É");
  });
  it("has a stand-in when there is none", () => {
    expect(workspaceInitial("")).toBe("?");
    expect(workspaceInitial("—")).toBe("?");
    expect(workspaceInitial(null)).toBe("?");
  });
});

describe("workspaceNameValue", () => {
  it("trims, and refuses an empty or oversized name", () => {
    expect(workspaceNameValue("  Acme  ")).toBe("Acme");
    expect(workspaceNameValue("   ")).toBeNull();
    expect(workspaceNameValue("a".repeat(WORKSPACE_NAME_MAX))).toHaveLength(WORKSPACE_NAME_MAX);
    expect(workspaceNameValue("a".repeat(WORKSPACE_NAME_MAX + 1))).toBeNull();
  });
});

describe("suffixedWorkspaceSlug", () => {
  it("is the name as a slug, then the suffix", () => {
    expect(suffixedWorkspaceSlug("Acme Inc.", "x7k2p9")).toBe("acme-inc-x7k2p9");
    expect(suffixedWorkspaceSlug("José's Notes", "ab12")).toBe("jose-s-notes-ab12");
  });
  it("always satisfies membership's slug rule", () => {
    for (const name of ["Acme", "  --  ", "日本語", "a".repeat(100), "x", "Ünïcödé & Co"]) {
      const slug = suffixedWorkspaceSlug(name, "q1w2e3");
      expect(slug).toMatch(SLUG_RE);
      expect(slug.length).toBeGreaterThanOrEqual(2);
      expect(slug.length).toBeLessThanOrEqual(63);
      expect(slug.endsWith("-q1w2e3")).toBe(true);
    }
  });
  it("survives a suffix with nothing usable in it", () => {
    expect(suffixedWorkspaceSlug("Acme", "!!")).toBe("acme-x");
  });
});

describe("workspaceAddress", () => {
  it("is the host and the workspace's path", () => {
    expect(workspaceAddress("keeper.example.com", "acme")).toBe("keeper.example.com/w/acme");
  });
});
