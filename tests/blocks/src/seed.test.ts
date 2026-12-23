// The deterministic seed (KN-1): `seedUpdateForPage` makes the same bytes on
// every call, in every runtime that builds it — the server's workerd bundle,
// the app's browser bundle and Node — and two seeds of one page are one root.

import path from "node:path";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import * as esbuild from "esbuild";
import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { SEED_CLIENT_ID, seedBlockIdForPage, seedUpdateForPage } from "@saas/blocks/seed";

const PAGE = "pg_0123456789ab4def8123456789abcdef";
const OTHER = "pg_fedcba9876544321a123456789abcdef";

/**
 * The seed of `PAGE`, pinned. THIS MUST NEVER CHANGE: a browser that seeded a
 * page offline with an older build and a server seeding it now must agree
 * byte for byte (see packages/blocks/src/seed.ts). If this fails, the change
 * that caused it is the bug.
 */
const PINNED_SEED_B64 = 
  "AQcAAAcBCGRvY3VtZW50AwpibG9ja0dyb3VwBwAAAAMOYmxvY2tDb250YWluZXIHAAABAwlwYXJhZ3JhcGgoAAACD2JhY2tncm91bmRDb2xvcgF3B2RlZmF1bHQoAAACCXRleHRDb2xvcgF3B2RlZmF1bHQoAAACDXRleHRBbGlnbm1lbnQBdwRsZWZ0KAAAAQJpZAF3EXNlZWQtMDEyMzQ1Njc4OWFiAA==";

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

interface RootSummary {
  roots: string[];
  containers: Array<{ id: unknown; children: string[] }>;
}

function summarize(doc: Y.Doc): RootSummary {
  const fragment = doc.getXmlFragment(PAGE_DOC_FRAGMENT);
  const roots = fragment.toArray().map((n) => (n instanceof Y.XmlElement ? n.nodeName : "text"));
  const group = fragment.get(0) as Y.XmlElement;
  const containers = group
    .toArray()
    .map((n) => n as Y.XmlElement)
    .map((c) => ({
      id: c.getAttribute("id"),
      children: c.toArray().map((n) => (n instanceof Y.XmlElement ? n.nodeName : "text")),
    }));
  return { roots, containers };
}

type SeedModule = { seedUpdateForPage: (pageId: string) => Uint8Array };

/** Bundle `seed.ts` the way a runtime's bundler would and evaluate it with no DOM. */
async function bundledSeed(conditions: string[], platform: esbuild.Platform): Promise<{ mod: SeedModule; code: string }> {
  const entry = path.resolve(process.cwd(), "../../packages/blocks/src/seed.ts");
  const built = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "cjs",
    platform,
    conditions,
    mainFields: ["browser", "module", "main"],
    target: "es2022",
    logLevel: "silent",
  });
  expect(built.errors).toEqual([]);
  const code = built.outputFiles[0]?.text ?? "";
  const moduleObj = { exports: {} as Record<string, unknown> };
  // No window, no document: neither a Worker nor this function has a DOM.
  const sandbox = vm.createContext({
    module: moduleObj,
    exports: moduleObj.exports,
    crypto: webcrypto,
    URL,
    TextEncoder,
    TextDecoder,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
  });
  vm.runInContext(code, sandbox);
  return { mod: moduleObj.exports as unknown as SeedModule, code };
}

describe("seedUpdateForPage (KN-1)", () => {
  it("is byte-identical across calls", () => {
    const a = seedUpdateForPage(PAGE);
    const b = seedUpdateForPage(PAGE);
    expect(a.length).toBeGreaterThan(0);
    expect(b64(b)).toBe(b64(a));
  });

  it("is pinned: the bytes never change between releases", () => {
    expect(b64(seedUpdateForPage(PAGE))).toBe(PINNED_SEED_B64);
  });

  it("differs per page, by the block id derived from the page id", () => {
    expect(seedBlockIdForPage(PAGE)).toBe("seed-0123456789ab");
    expect(b64(seedUpdateForPage(OTHER))).not.toBe(b64(seedUpdateForPage(PAGE)));

    const doc = new Y.Doc();
    Y.applyUpdate(doc, seedUpdateForPage(PAGE));
    expect(summarize(doc)).toEqual({
      roots: ["blockGroup"],
      containers: [{ id: "seed-0123456789ab", children: ["paragraph"] }],
    });
  });

  it("is written by Yjs client 0 alone", () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, seedUpdateForPage(PAGE));
    expect([...Y.decodeStateVector(Y.encodeStateVector(doc)).keys()]).toEqual([SEED_CLIENT_ID]);
  });

  it("refuses what is not a page id", () => {
    expect(() => seedUpdateForPage("pg_xyz")).toThrow(/Not a page id/);
    expect(() => seedUpdateForPage("0123456789ab4def8123456789abcdef")).toThrow(/Not a page id/);
    expect(() => seedUpdateForPage("pg_0123456789AB4DEF8123456789ABCDEF")).toThrow(/Not a page id/);
  });

  it("two seeds of one page applied to one Y.Doc leave exactly one root paragraph", () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, seedUpdateForPage(PAGE));
    const once = Y.encodeStateAsUpdate(doc);
    Y.applyUpdate(doc, seedUpdateForPage(PAGE));
    expect(b64(Y.encodeStateAsUpdate(doc))).toBe(b64(once));
    expect(summarize(doc)).toEqual({
      roots: ["blockGroup"],
      containers: [{ id: "seed-0123456789ab", children: ["paragraph"] }],
    });
  });

  it("a seed that arrives after edits made on the other seed changes nothing", () => {
    // The browser seeded offline and typed; the server's seed arrives later.
    const browser = new Y.Doc();
    Y.applyUpdate(browser, seedUpdateForPage(PAGE));
    const paragraph = ((browser.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlElement)
      .get(0) as Y.XmlElement;
    const text = new Y.XmlText();
    text.insert(0, "written offline");
    paragraph.insert(0, [text]);
    const before = b64(Y.encodeStateAsUpdate(browser));

    Y.applyUpdate(browser, seedUpdateForPage(PAGE));
    expect(b64(Y.encodeStateAsUpdate(browser))).toBe(before);
    expect(summarize(browser).containers).toHaveLength(1);
  });

  it("the server's (workerd) and the browser's bundles build the same bytes as Node", async () => {
    const node = b64(seedUpdateForPage(PAGE));

    // wrangler's resolution for pages-worker.
    const server = await bundledSeed(["workerd", "worker", "browser", "module", "import"], "neutral");
    // The app's resolution (webpack, client side).
    const browser = await bundledSeed(["browser", "module", "import"], "browser");

    // The browser bundle must not drag React DOM in.
    expect(browser.code).not.toMatch(/react-dom/);

    const fromServer = server.mod.seedUpdateForPage(PAGE);
    const fromBrowser = browser.mod.seedUpdateForPage(PAGE);
    expect(b64(fromServer)).toBe(node);
    expect(b64(fromBrowser)).toBe(node);

    // And the two, applied to one document, are one root paragraph.
    const doc = new Y.Doc();
    Y.applyUpdate(doc, fromServer);
    Y.applyUpdate(doc, fromBrowser);
    expect(summarize(doc)).toEqual({
      roots: ["blockGroup"],
      containers: [{ id: "seed-0123456789ab", children: ["paragraph"] }],
    });
  }, 60_000);
});
