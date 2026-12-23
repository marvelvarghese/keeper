// KU-2: Settings → API keys, and keys as Connections in the Share dialog.
import { connectionsOf, expiresAtOf, expiryText, keyAccessLabel, KEY_ROLES, type ApiKeyLike } from "@web-console-next/lib/api-keys";
import { accessRows, suggestConnections, type AccessEntryLike, type AccessLike } from "@web-console-next/lib/sharing";

const NOW = new Date("2026-12-23T12:00:00.000Z");
const key = (over: Partial<ApiKeyLike> & { role?: string; sp?: string } = {}): ApiKeyLike => ({
  label: "Nightly export",
  prefix: "sk_1a2b",
  expiresAt: null,
  revokedAt: null,
  servicePrincipal: { subjectId: over.sp ?? "sp_1", role: over.role ?? "builder" },
  ...over,
});

describe("lib/api-keys", () => {
  it("offers viewer and builder only, and names what a script made", () => {
    expect(Object.values(KEY_ROLES)).toEqual(["viewer", "builder"]);
    expect(["viewer", "builder", "admin", "owner", "project_viewer", "none"].map(keyAccessLabel)).toEqual([
      "Read", "Read and write", "Everything", "Everything", "Limited", "No access",
    ]);
  });

  it("works out and words the expiry", () => {
    expect(expiresAtOf(null, NOW)).toBeNull();
    expect(expiresAtOf(30, NOW)).toBe("2027-01-22T12:00:00.000Z");
    expect(expiryText({ expiresAt: null }, NOW)).toBe("No expiry");
    expect(expiryText({ expiresAt: "2027-03-05T12:00:00.000Z" }, NOW)).toBe("Expires 5 Mar 2027");
    expect(expiryText({ expiresAt: "2026-12-23T12:00:00.000Z" }, NOW)).toBe("Expired");
  });

  it("offers a page to its keys with page access, a read key to view only, and tells two of one name apart", () => {
    const list = connectionsOf(
      [key({ role: "viewer" }), key({ sp: "sp_2" }), key({ revokedAt: "2026-12-01T00:00:00Z" }), key({ expiresAt: "2026-12-01T00:00:00Z", sp: "sp_3" }), key({ role: "billing_admin" }), key({ role: "none", sp: "sp_4" })],
      NOW,
    );
    expect(list.map((c) => [c.serviceId, c.roles, c.detail, c.works])).toEqual([
      ["sp_1", ["view"], "sk_1a2b… · Read", true],
      ["sp_2", ["edit", "comment", "view"], "sk_1a2b… · Read and write", true],
      ["sp_3", ["edit", "comment", "view"], "sk_1a2b… · Read and write", false],
      ["sp_4", ["edit", "comment", "view"], "sk_1a2b… · No access", false],
    ]);
    expect(suggestConnections("night", list, null).map((c) => c.serviceId)).toEqual(["sp_1", "sp_2"]);
  });
});

describe("connections in the access list", () => {
  const connections = connectionsOf([key()], NOW);
  const grant: AccessEntryLike = {
    grantId: "grt_1", principal: { serviceId: "sp_1" }, role: "view", from: "pg_1", fromTitle: "Plans", inherited: false,
  };
  const access: AccessLike = { level: "full", canShare: true, restricted: null, entries: [grant] };

  it("come last, named when the caller can list keys, and can always be removed", () => {
    const [, row] = accessRows(access, "Acme", [], { connections });
    expect(row).toMatchObject({ kind: "connection", label: "Nightly export", menu: { kind: "change", remove: true } });
    const [, unnamed] = accessRows(access, "Acme", []);
    expect(unnamed).toMatchObject({ label: "A connection", menu: { kind: "change", options: [], remove: true } });
    expect(accessRows({ ...access, canShare: false }, "Acme", [])[1]!.menu.kind).toBe("none");
  });

  it("are suggested by name until the page is shared with them", () => {
    expect(suggestConnections("night", connections, null).map((c) => c.name)).toEqual(["Nightly export"]);
    expect(suggestConnections("", connections, null)).toEqual([]);
    expect(suggestConnections("night", connections, access)).toEqual([]);
  });
});
