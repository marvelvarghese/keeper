import { parseLaunchAction, withLaunchAction, withoutLaunchAction } from "@web-console-next/lib/launch-action";

// keeper-offline KN-5: the installed app's shortcuts open `/?action=…`; the
// root carries the action to the workspace, the frame does it and drops it.

describe("parseLaunchAction", () => {
  it("reads new-page and search, with or without the ?", () => {
    expect(parseLaunchAction("?action=new-page")).toBe("new-page");
    expect(parseLaunchAction("action=search")).toBe("search");
    expect(parseLaunchAction("?source=pwa&action=search")).toBe("search");
  });
  it("is null for anything else", () => {
    expect(parseLaunchAction("")).toBeNull();
    expect(parseLaunchAction(null)).toBeNull();
    expect(parseLaunchAction("?source=pwa")).toBeNull();
    expect(parseLaunchAction("?action=delete-everything")).toBeNull();
    expect(parseLaunchAction("?action=")).toBeNull();
  });
});

describe("withLaunchAction", () => {
  it("puts the action on a workspace address", () => {
    expect(withLaunchAction("/w/acme/home", "new-page")).toBe("/w/acme/home?action=new-page");
    expect(withLaunchAction("/w/acme/home?settings=account", "search")).toBe(
      "/w/acme/home?settings=account&action=search",
    );
    expect(withLaunchAction("/w/acme/home#x", "search")).toBe("/w/acme/home?action=search#x");
  });
  it("leaves the path alone without an action or outside a workspace", () => {
    expect(withLaunchAction("/w/acme/home", null)).toBe("/w/acme/home");
    expect(withLaunchAction("/welcome", "new-page")).toBe("/welcome");
    expect(withLaunchAction("/create-workspace", "search")).toBe("/create-workspace");
  });
});

describe("withoutLaunchAction", () => {
  it("drops the action and the pwa marker, keeps the rest", () => {
    expect(withoutLaunchAction("?action=search")).toBe("");
    expect(withoutLaunchAction("?settings=members&action=new-page")).toBe("?settings=members");
    expect(withoutLaunchAction("?source=pwa&action=search")).toBe("");
    expect(withoutLaunchAction("")).toBe("");
  });
});
