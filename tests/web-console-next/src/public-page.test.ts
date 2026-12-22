// KS-10: the published page's helpers.
import { edgeBindingName, edgeRequestHeaders, publicHref, publicPagePath, publishErrorMessage, publishView, publishedUrl, robotsFor } from "@/lib/public-page";
import { readFileSync } from "node:fs";

const SLUG = "4fZk9Qx2LmP7aB3cD5eF6g";
const PAGE = "pg_abcdef0123456789abcdef0123456789";

describe("the published page (KS-10)", () => {
  test("only the addresses the edge accepts make a request", () => {
    expect(publicPagePath(SLUG)).toBe(`/v1/public/pages/${SLUG}`);
    expect(publicPagePath(SLUG, PAGE)).toBe(`/v1/public/pages/${SLUG}/${PAGE}`);
    for (const [slug, page] of [["short", undefined], [`${SLUG}x`, undefined], [SLUG, "pg_x"], [SLUG, "../etc"], [`${SLUG.slice(0, 21)}/`, undefined]] as const) {
      expect([slug, page, publicPagePath(slug, page)]).toEqual([slug, page, null]);
    }
  });

  test("links within the tree", () => {
    expect(publicHref(SLUG, PAGE, "pg_root")).toBe(`/s/${SLUG}/${PAGE}`);
    expect(publicHref(SLUG, "pg_root", "pg_root")).toBe(`/s/${SLUG}`);
    expect(publicHref(SLUG, null)).toBe(`/s/${SLUG}`);
  });

  test("robots: noindex unless the owner allowed search engines", () => {
    expect(robotsFor(null)).toEqual({ index: false, follow: false });
    expect(robotsFor({ indexable: false })).toEqual({ index: false, follow: false });
    expect(robotsFor({ indexable: true })).toEqual({ index: true, follow: true });
  });

  test("the edge gets the visitor's address and nothing of their session", () => {
    const incoming = new Map<string, string>([
      ["cf-connecting-ip", "203.0.113.7"],
      ["cookie", "session=secret"],
      ["authorization", "Bearer secret"],
    ]);
    const out = edgeRequestHeaders({ get: (n) => incoming.get(n) ?? null });
    expect(out).toEqual({ accept: "application/json", "cf-connecting-ip": "203.0.113.7" });
  });

  test("each environment reads its own edge; the console binds both", () => {
    expect(edgeBindingName("prod")).toBe("API_EDGE_PROD");
    expect(edgeBindingName("stage")).toBe("API_EDGE_STAGE");
    expect(edgeBindingName(undefined)).toBe("API_EDGE_STAGE");
    const raw = readFileSync(new URL("../../../apps/web-console-next/wrangler.jsonc", import.meta.url), "utf8");
    expect(raw).toContain('{ "binding": "API_EDGE_STAGE", "service": "keeper-api-edge-stage" }');
    expect(raw).toContain('{ "binding": "API_EDGE_PROD", "service": "keeper-api-edge-prod" }');
  });
});

describe("the Publish tab (KS-10)", () => {
  test("loading, unpublished and published, with or without full access", () => {
    expect(publishView(undefined, true, "https://app.example")).toEqual({ kind: "loading" });
    expect(publishView(null, false, "https://app.example")).toEqual({ kind: "unpublished", canPublish: false });
    expect(publishView({ slug: SLUG, indexable: true }, true, "https://app.example/")).toEqual({
      kind: "published",
      url: `https://app.example/s/${SLUG}`,
      indexable: true,
      canPublish: true,
    });
    expect(publishedUrl("https://a.example//", SLUG)).toBe(`https://a.example/s/${SLUG}`);
  });

  test("an error says what to do", () => {
    expect(publishErrorMessage(403)).toMatch(/members/);
    expect(publishErrorMessage(404)).toMatch(/full access/);
    expect(publishErrorMessage(422)).toMatch(/databases/);
    expect(publishErrorMessage(undefined)).toMatch(/Try again/);
  });
});
