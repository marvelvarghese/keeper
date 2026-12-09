import { SOLO_MODE, TENANT_NOUN, orgHomePath } from "@web-console-next/lib/solo-mode";
import { buildSettingsNav, flattenSettingsNav } from "@web-console-next/components/shell/settings-nav";

// The build-time env, typed locally: this package compiles without node types.
declare const process: { env: Record<string, string | undefined> };

/**
 * KP-2: Keeper ships as a multi-member workspace product. The console's Solo
 * switch is inlined at build time from next.config.mjs, so what ships is that
 * file's default, and it has to agree with SOLO_MODE "false" in api-edge,
 * identity-worker and membership-worker.
 */
describe("the console as shipped (solo mode off)", () => {
  it('next.config.mjs inlines NEXT_PUBLIC_SOLO_MODE "false" when the build does not set it', async () => {
    delete process.env.NEXT_PUBLIC_SOLO_MODE;
    // A non-literal specifier: the config is plain ESM with no type declarations.
    const specifier = "../../../apps/web-console-next/next.config.mjs";
    const loaded = (await import(specifier)) as { default: { env: Record<string, string> } };
    expect(loaded.default.env.NEXT_PUBLIC_SOLO_MODE).toBe("false");
  });

  it("without the flag the console is the multi-tenant one", () => {
    expect(SOLO_MODE).toBe(false);
    expect(TENANT_NOUN).toBe("Organization");
    expect(orgHomePath("acme")).toBe("/orgs/acme/projects");
  });

  it("shows members and invitations in settings by default", () => {
    const hrefs = flattenSettingsNav(buildSettingsNav("acme")).map((l) => l.href);
    expect(hrefs).toEqual(
      expect.arrayContaining(["/orgs/acme/settings/members", "/orgs/acme/settings/invitations"]),
    );
  });
});
