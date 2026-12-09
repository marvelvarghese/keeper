import { isFirstRun, landingPath, landingWorkspace, oldestWorkspace } from "@web-console-next/lib/landing";
import { resolveLanding } from "@web-console-next/lib/resolve-landing";

const ws = (slug: string, createdAt: string) => ({ slug, createdAt });
const acme = ws("acme", "2026-01-01T00:00:00Z");
const beta = ws("beta", "2026-02-01T00:00:00Z");

const input = (over: Partial<Parameters<typeof landingPath>[0]> = {}) => ({
  workspaces: [acme, beta],
  profileLastSlug: null,
  localLastSlug: null,
  welcomed: true,
  next: null,
  ...over,
});

describe("oldestWorkspace", () => {
  it("is the earliest created, whatever the order", () => {
    expect(oldestWorkspace([beta, acme])).toBe(acme);
    expect(oldestWorkspace([])).toBeNull();
  });
});

describe("landingWorkspace", () => {
  it("prefers the profile's last workspace, then this browser's, then the oldest", () => {
    expect(landingWorkspace([acme, beta], "beta", "acme")).toBe(beta);
    expect(landingWorkspace([acme, beta], null, "beta")).toBe(beta);
    expect(landingWorkspace([beta, acme], null, null)).toBe(acme);
  });
  it("ignores a remembered workspace the person is no longer in", () => {
    expect(landingWorkspace([acme, beta], "gone", "beta")).toBe(beta);
    expect(landingWorkspace([acme, beta], "gone", "also-gone")).toBe(acme);
  });
});

describe("isFirstRun", () => {
  const fresh = { workspaces: [acme], profileLastSlug: null, welcomed: false };

  it("is a person with the one workspace sign-in made, who has never opened it", () => {
    expect(isFirstRun(fresh)).toBe(true);
  });
  it("is over once the profile has recorded a workspace, on any device", () => {
    expect(isFirstRun({ ...fresh, profileLastSlug: "acme" })).toBe(false);
  });
  it("is over once this browser has shown the welcome screen", () => {
    expect(isFirstRun({ ...fresh, welcomed: true })).toBe(false);
  });
  it("never applies to somebody in several workspaces, or in none", () => {
    expect(isFirstRun({ ...fresh, workspaces: [acme, beta] })).toBe(false);
    expect(isFirstRun({ ...fresh, workspaces: [] })).toBe(false);
    expect(isFirstRun({ ...fresh, workspaces: null })).toBe(false);
  });
});

describe("landingPath", () => {
  it("goes to Home of the last workspace", () => {
    expect(landingPath(input({ profileLastSlug: "beta" }))).toBe("/w/beta/home");
    expect(landingPath(input())).toBe("/w/acme/home");
  });

  it("sends an account with no workspace to create one, whatever it was after", () => {
    expect(landingPath(input({ workspaces: [] }))).toBe("/create-workspace");
    expect(landingPath(input({ workspaces: [], next: "/w/acme/home" }))).toBe("/create-workspace");
  });

  it("welcomes a first sign-in, once", () => {
    const first = input({ workspaces: [acme], welcomed: false });
    expect(landingPath(first)).toBe("/welcome");
    expect(landingPath({ ...first, welcomed: true })).toBe("/w/acme/home");
    expect(landingPath({ ...first, profileLastSlug: "acme" })).toBe("/w/acme/home");
  });

  it("returns to where the person was going, before any welcome", () => {
    expect(landingPath(input({ next: "/w/beta/home?settings=members" }))).toBe("/w/beta/home?settings=members");
    expect(landingPath(input({ workspaces: [acme], welcomed: false, next: "/invite/tok_1" }))).toBe("/invite/tok_1");
  });

  it("does not take an unreadable list for an empty one", () => {
    expect(landingPath(input({ workspaces: null, localLastSlug: "beta" }))).toBe("/w/beta/home");
    expect(landingPath(input({ workspaces: null, next: "/w/acme/home" }))).toBe("/w/acme/home");
    // Nothing known at all: the create screen reads the list itself and says so if it cannot.
    expect(landingPath(input({ workspaces: null }))).toBe("/create-workspace");
  });
});

// No DOM here, so localStorage reads come back empty: this is a new browser.
describe("resolveLanding", () => {
  const client = (lastOrgSlug: string | null, organizations: { slug: string; createdAt: string }[]) => ({
    auth: { getProfile: async () => ({ user: { id: "usr_1", lastOrgSlug } }) },
    organizations: { list: async () => ({ organizations }) },
  });
  const failing = async (): Promise<never> => {
    throw new Error("offline");
  };

  it("follows the profile's last workspace", async () => {
    expect(await resolveLanding(client("beta", [acme, beta]))).toBe("/w/beta/home");
  });

  it("welcomes a new account in a new browser", async () => {
    expect(await resolveLanding(client(null, [acme]))).toBe("/welcome");
  });

  it("checks `next` itself: a foreign address is dropped, a path is followed", async () => {
    expect(await resolveLanding(client("acme", [acme]), "https://evil.example")).toBe("/w/acme/home");
    expect(await resolveLanding(client("acme", [acme]), "//evil.example")).toBe("/w/acme/home");
    expect(await resolveLanding(client("acme", [acme]), "/w/acme/home?settings=members")).toBe(
      "/w/acme/home?settings=members",
    );
  });

  it("still answers when the profile cannot be read, and welcomes nobody on a guess", async () => {
    const list = (organizations: typeof acme[]) => ({
      auth: { getProfile: failing },
      organizations: { list: async () => ({ organizations }) },
    });
    expect(await resolveLanding(list([acme, beta]))).toBe("/w/acme/home");
    expect(await resolveLanding(list([acme]))).toBe("/w/acme/home");
  });

  it("still answers when nothing can be read", async () => {
    const c = { auth: { getProfile: failing }, organizations: { list: failing } };
    expect(await resolveLanding(c)).toBe("/create-workspace");
  });
});
