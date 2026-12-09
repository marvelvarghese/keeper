import { loginPathFor, safeRedirectTarget } from "@web-console-next/lib/redirect";

// `next` comes from the address bar. Only a path on this origin is followed.
describe("safeRedirectTarget", () => {
  it("keeps a same-origin path, with its query and fragment", () => {
    expect(safeRedirectTarget("/w/acme/home")).toBe("/w/acme/home");
    expect(safeRedirectTarget("/w/acme/home?settings=members")).toBe("/w/acme/home?settings=members");
    expect(safeRedirectTarget("/w/acme/p_1#block-2")).toBe("/w/acme/p_1#block-2");
  });

  it("refuses anything that names another origin", () => {
    for (const evil of [
      "https://evil.example/w/acme",
      "http://evil.example",
      "//evil.example",
      "//evil.example/w/acme/home",
      "///evil.example",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "evil.example",
      "w/acme/home",
      "@evil.example",
    ]) {
      expect(safeRedirectTarget(evil)).toBeNull();
    }
  });

  it("refuses the spellings a browser would turn into another origin", () => {
    for (const evil of [
      "/\\evil.example",
      "\\\\evil.example",
      "/\\/evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r/evil.example",
      "/w/acme\\..\\..\\evil",
      "/\u0000/evil.example",
    ]) {
      expect(safeRedirectTarget(evil)).toBeNull();
    }
  });

  it("refuses a path that normalises to a protocol-relative one", () => {
    expect(safeRedirectTarget("/.//evil.example")).toBeNull();
    expect(safeRedirectTarget("/w/..//evil.example")).toBeNull();
  });

  it("keeps a host that only appears inside the path or query", () => {
    expect(safeRedirectTarget("/w/acme/home?from=https://evil.example")).toBe(
      "/w/acme/home?from=https://evil.example",
    );
    expect(safeRedirectTarget("/w/evil.example/home")).toBe("/w/evil.example/home");
  });

  it("does not return to the sign-in screens, or to the root", () => {
    expect(safeRedirectTarget("/login")).toBeNull();
    expect(safeRedirectTarget("/login?next=/w/acme/home")).toBeNull();
    expect(safeRedirectTarget("/auth/callback")).toBeNull();
    expect(safeRedirectTarget("/")).toBeNull();
    // A path that merely starts with the same letters is an ordinary path.
    expect(safeRedirectTarget("/logins")).toBe("/logins");
  });

  it("refuses nothing-like and oversized values", () => {
    expect(safeRedirectTarget(null)).toBeNull();
    expect(safeRedirectTarget(undefined)).toBeNull();
    expect(safeRedirectTarget("")).toBeNull();
    expect(safeRedirectTarget(`/${"a".repeat(3000)}`)).toBeNull();
  });
});

describe("loginPathFor", () => {
  it("carries where the visitor was going", () => {
    expect(loginPathFor("/w/acme/home?settings=members")).toBe(
      "/login?next=%2Fw%2Facme%2Fhome%3Fsettings%3Dmembers",
    );
  });

  it("is plain /login when there is nowhere safe to return to", () => {
    expect(loginPathFor("/")).toBe("/login");
    expect(loginPathFor("//evil.example")).toBe("/login");
    expect(loginPathFor(null)).toBe("/login");
  });

  it("round-trips through the address bar", () => {
    const login = new URL(loginPathFor("/w/acme/home?settings=members"), "http://app.test");
    expect(safeRedirectTarget(login.searchParams.get("next"))).toBe("/w/acme/home?settings=members");
  });
});
