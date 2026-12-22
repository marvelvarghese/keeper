import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Jest runs from tests/web-console-next.
const APP = resolve(process.cwd(), "../../apps/web-console-next");
import { EMBED_FRAME_ORIGINS } from "@saas/blocks/embeds";

// KB-5: the app's CSP (apps/web-console-next/csp.mjs, read by next.config.mjs).
// It is plain ESM for Next's config, so it is evaluated in a child node.
function load(): { frames: string[]; enforced: string; reportOnly: string } {
  const file = pathToFileURL(resolve(APP, "csp.mjs")).href;
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import(${JSON.stringify(file)}); console.log(JSON.stringify({ frames: m.CSP_FRAME_ORIGINS, enforced: m.enforcedPolicy(), reportOnly: m.reportOnlyPolicy() }));`,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(out);
}

describe("the app's Content-Security-Policy (KB-5)", () => {
  const csp = load();

  it("frames exactly the embed allow-list's origins", () => {
    expect([...csp.frames].sort()).toEqual([...EMBED_FRAME_ORIGINS].sort());
    expect(csp.enforced).toContain(`frame-src 'self' ${csp.frames.join(" ")}`);
  });

  it("enforces no plugins, no <base> and no framing of the app", () => {
    expect(csp.enforced.split("; ")).toEqual(
      expect.arrayContaining(["object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'"]),
    );
    expect(csp.enforced).not.toMatch(/\*|https:(?!\/\/)/);
  });

  it("reports on the whole policy of design 2.5", () => {
    for (const directive of ["default-src 'self'", "connect-src 'self' https://*.workers.dev wss://*.workers.dev", "img-src 'self' data: blob: https:", "object-src 'none'"]) {
      expect(csp.reportOnly).toContain(directive);
    }
  });

  it("next.config.mjs sends both on every route", () => {
    const config = execFileSync(process.execPath, ["-e", "process.stdout.write(require('fs').readFileSync(process.argv[1], 'utf8'))", resolve(APP, "next.config.mjs")], {
      encoding: "utf8",
    });
    expect(config).toContain('source: "/:path*"');
    expect(config).toContain("enforcedPolicy()");
    expect(config).toContain("reportOnlyPolicy()");
  });
});
