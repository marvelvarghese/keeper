import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import * as Y from "yjs";
import type { CreatePageRequest } from "@saas/contracts/pages";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { seedBlockIdForPage, seedUpdateForPage } from "@saas/blocks/seed";
import {
  hasOverlayTitleBar,
  DESKTOP_SCHEME,
  QUICK_NOTE_DONE_PATH,
  QUICK_NOTE_PATH,
  appPathFromDesktopLink,
  desktopHomeLink,
  desktopLinkForPath,
  desktopPageLink,
  isDesktopApp,
  isMobileShell,
  shellPlatform,
} from "@web-console-next/lib/desktop";
import {
  InProcessLocks,
  MemoryOutboxStore,
  Outbox,
  type OutboxPagesClient,
  type OutboxRequestOptions,
} from "@web-console-next/lib/outbox";
import { bindLocalDoc, localDocName } from "@web-console-next/lib/local-doc";
import {
  createQuickNote,
  quickNoteLines,
  quickNoteTitle,
  quickNoteWorkspace,
  writeNoteIntoDoc,
} from "@web-console-next/lib/quick-note";

// keeper-offline KN-6: the desktop app's side of the web app — detecting the
// Tauri shell, the keeper:// links (the same table the shell's Rust parser is
// tested against), and the quick note, which makes a page through the outbox.

const PG = "pg_0123456789abcdef0123456789abcdef";

// --- detection ----------------------------------------------------------------------

describe("isDesktopApp", () => {
  it("is false with no window (the server) and in a plain browser", () => {
    expect(isDesktopApp(null)).toBe(false);
    expect(isDesktopApp(undefined)).toBe(false);
    expect(isDesktopApp({})).toBe(false);
    // Node has no window: the default is the server's answer.
    expect(isDesktopApp()).toBe(false);
  });

  it("is true for any of the globals the Tauri shell leaves", () => {
    expect(isDesktopApp({ __TAURI_INTERNALS__: { invoke: () => undefined } })).toBe(true);
    expect(isDesktopApp({ __TAURI__: {} })).toBe(true);
    expect(isDesktopApp({ __KEEPER_DESKTOP__: { scheme: "keeper" } })).toBe(true);
    expect(isDesktopApp({ __TAURI__: undefined, __TAURI_INTERNALS__: null })).toBe(false);
  });
});

// keeper-meetings KG-13: the same shell on iOS and Android says which it is.
describe("isMobileShell / shellPlatform", () => {
  const shell = (platform?: unknown) => ({
    __TAURI_INTERNALS__: {},
    __KEEPER_DESKTOP__: platform === undefined ? { scheme: "keeper", version: "0.1.0" } : { scheme: "keeper", platform },
  });

  it("reads the platform the shell's marker names", () => {
    expect(shellPlatform(shell("ios"))).toBe("ios");
    expect(shellPlatform(shell("macos"))).toBe("macos");
    // A desktop build before KG-13 names none: a computer.
    expect(shellPlatform(shell())).toBeNull();
    expect(shellPlatform(shell(""))).toBeNull();
    expect(shellPlatform(shell(42))).toBeNull();
    expect(shellPlatform({ __KEEPER_DESKTOP__: "keeper" })).toBeNull();
    expect(shellPlatform(null)).toBeNull();
    expect(shellPlatform()).toBeNull();
  });

  it("is true only inside the shell on a phone", () => {
    expect(isMobileShell(shell("ios"))).toBe(true);
    expect(isMobileShell(shell("android"))).toBe(true);
    for (const p of ["macos", "windows", "linux"]) expect(isMobileShell(shell(p))).toBe(false);
    expect(isMobileShell(shell())).toBe(false);
    expect(isMobileShell({})).toBe(false);
    expect(isMobileShell()).toBe(false);
    // The phone app is still the shell: native recording keys off isDesktopApp.
    expect(isDesktopApp(shell("android"))).toBe(true);
  });

  it("falls back to a phone user agent inside the shell when the marker names no platform", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
    const android = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0 Mobile Safari/537.36";
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    // Seen in the iOS simulator: only Tauri's own global, no marker.
    expect(isMobileShell({ __TAURI_INTERNALS__: {} }, iphone)).toBe(true);
    expect(isMobileShell({ __TAURI_INTERNALS__: {} }, android)).toBe(true);
    expect(isMobileShell({ __TAURI_INTERNALS__: {} }, mac)).toBe(false);
    expect(isMobileShell(shell(), iphone)).toBe(true);
    // A marker that names a platform wins over the user agent.
    expect(isMobileShell(shell("macos"), iphone)).toBe(false);
    // Outside the shell a phone browser is not the phone app.
    expect(isMobileShell({}, iphone)).toBe(false);
    expect(isMobileShell(null, iphone)).toBe(false);
  });

  // KG-18: with WKAppBoundDomains in the iOS Info.plist, WKWebView injects no
  // script (Tauri's IPC, the shell marker) unless the webview limits its
  // navigations to those domains. Seen in the simulator: the page had neither
  // __TAURI_INTERNALS__ nor __KEEPER_DESKTOP__, so it never knew it was the
  // phone app.
  it("opts the iOS webview into app-bound domains, which list the app's hosts", () => {
    const read = (path: string) => readFileSync(new URL(`../../../apps/desktop/src-tauri/${path}`, import.meta.url), "utf8");
    const plist = read("Info.ios.plist");
    expect(plist).toContain("<key>WKAppBoundDomains</key>");
    for (const host of [
      "keeper-web-console-next-prod.cookpool.workers.dev",
      "keeper-web-console-next-stage.cookpool.workers.dev",
    ]) {
      expect(plist).toContain(`<string>${host}</string>`);
    }
    expect(read("src/lib.rs")).toMatch(
      /#\[cfg\(target_os = "ios"\)\]\s*let builder = builder\.limit_navigations_to_app_bound_domains\(true\);/,
    );
  });
});

// --- links --------------------------------------------------------------------------

interface LinkCase {
  link: string;
  path: string | null;
}
const CASES = (
  JSON.parse(readFileSync(new URL("../../../apps/desktop/link-cases.json", import.meta.url), "utf8")) as {
    cases: LinkCase[];
  }
).cases;

describe("keeper:// links", () => {
  it("has a shared table with both kinds and refusals", () => {
    expect(CASES.length).toBeGreaterThan(20);
    expect(CASES.some((c) => c.path?.includes("/p/"))).toBe(true);
    expect(CASES.some((c) => c.path?.endsWith("/home"))).toBe(true);
    expect(CASES.filter((c) => c.path === null).length).toBeGreaterThan(15);
  });

  it.each(CASES)("$link → $path", ({ link, path }) => {
    expect(appPathFromDesktopLink(link)).toBe(path);
  });

  it("refuses a slug longer than 63 characters and accepts 63", () => {
    expect(appPathFromDesktopLink(`keeper://w/${"a".repeat(64)}/home`)).toBeNull();
    expect(appPathFromDesktopLink(`keeper://w/${"a".repeat(63)}/home`)).toBe(`/w/${"a".repeat(63)}/home`);
  });

  it("builds the desktop form of an app address, and round-trips it", () => {
    expect(DESKTOP_SCHEME).toBe("keeper");
    expect(desktopPageLink("acme", PG)).toBe(`keeper://w/acme/p/${PG}`);
    expect(desktopHomeLink("acme")).toBe("keeper://w/acme/home");
    expect(desktopLinkForPath(`/w/acme/p/${PG}`)).toBe(`keeper://w/acme/p/${PG}`);
    expect(desktopLinkForPath("/w/acme/home")).toBe("keeper://w/acme/home");
    for (const path of [`/w/acme/p/${PG}`, "/w/acme/home"]) {
      expect(appPathFromDesktopLink(desktopLinkForPath(path)!)).toBe(path);
    }
  });

  it("has no desktop form for addresses the shell would not open", () => {
    expect(desktopLinkForPath("/w/acme")).toBeNull();
    expect(desktopLinkForPath("/w/acme/settings")).toBeNull();
    expect(desktopLinkForPath("/w/_/p/_")).toBeNull();
    expect(desktopLinkForPath("/w/Acme/home")).toBeNull();
    expect(desktopLinkForPath("/w/acme/p/pg_short")).toBeNull();
    expect(desktopLinkForPath("/login")).toBeNull();
    expect(desktopPageLink("acme", "pg_x")).toBeNull();
    expect(desktopHomeLink("a/b")).toBeNull();
  });

  it("names the quick-note addresses the shell knows", () => {
    expect(QUICK_NOTE_PATH).toBe("/quick-note");
    expect(QUICK_NOTE_DONE_PATH).toBe("/quick-note/done");
    // The Rust side hard-codes the same two paths.
    const lib = readFileSync(new URL("../../../apps/desktop/src-tauri/src/lib.rs", import.meta.url), "utf8");
    expect(lib).toContain(`"${QUICK_NOTE_PATH}"`);
    expect(lib).toContain(`"${QUICK_NOTE_DONE_PATH}"`);
  });
});

// --- the quick note -----------------------------------------------------------------

const ORG = "org_00000000000000000000000000000001";
const USR = "usr_00000000000000000000000000000001";
/** A client-chosen page id (KN-1: a v4 UUID). */
const NOTE = "pg_0123456789ab4def8123456789abcdef";

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 5));
}

/** A pages client that records creates and can be told to fail like a network. */
class FakePages {
  creates: Array<{ body: CreatePageRequest; key: string }> = [];
  offline = false;
  private readonly fail = () => Promise.reject(new TypeError("Failed to fetch"));
  readonly client: OutboxPagesClient = {
    create: (_org: string, body: CreatePageRequest, opts: OutboxRequestOptions) => {
      if (this.offline) return this.fail();
      this.creates.push({ body, key: opts.idempotencyKey });
      return Promise.resolve({ page: { id: body.id } } as never);
    },
    update: () => Promise.reject(new Error("unexpected")),
    trash: () => Promise.reject(new Error("unexpected")),
    restore: () => Promise.reject(new Error("unexpected")),
    addFavorite: () => Promise.reject(new Error("unexpected")),
    removeFavorite: () => Promise.reject(new Error("unexpected")),
  };
}

function outboxWith(pages: FakePages, store = new MemoryOutboxStore(), online = () => true): Outbox {
  return new Outbox({
    orgId: ORG,
    store,
    client: pages.client,
    locks: new InProcessLocks(),
    lockName: `keeper:outbox:${USR}:${ORG}`,
    online,
    clock: { setTimeout: () => 0, clearTimeout: () => undefined },
  });
}

async function readDeviceCopy(pageId: string): Promise<Y.Doc> {
  const doc = new Y.Doc();
  const local = bindLocalDoc(localDocName(USR, ORG, pageId), doc);
  await local.whenSynced;
  await local.destroy();
  return doc;
}

function paragraphs(doc: Y.Doc): Array<{ id: string; text: string }> {
  const group = doc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement;
  return group.toArray().map((node) => {
    const block = node as Y.XmlElement;
    const p = block.get(0) as Y.XmlElement;
    return { id: block.getAttribute("id") as string, text: p.toArray().map((t) => (t as Y.XmlText).toString()).join("") };
  });
}

describe("quick note", () => {
  it("chooses this device's last workspace, then the profile's, then the oldest", () => {
    const list = [
      { id: "org_b", slug: "b", createdAt: "2026-02-01T00:00:00Z" },
      { id: "org_a", slug: "a", createdAt: "2026-01-01T00:00:00Z" },
    ];
    expect(quickNoteWorkspace(list, "b", "a")?.id).toBe("org_b");
    expect(quickNoteWorkspace(list, "gone", "b")?.id).toBe("org_b");
    expect(quickNoteWorkspace(list, null, null)?.id).toBe("org_a");
    expect(quickNoteWorkspace([], "a", "a")).toBeNull();
  });

  it("tidies the title and the lines", () => {
    expect(quickNoteTitle("  Call\n  Sam  ")).toBe("Call Sam");
    expect(quickNoteTitle("x".repeat(300))).toHaveLength(200);
    expect(quickNoteLines("one\r\ntwo\n\nthree\n\n  \n")).toEqual(["one", "two", "", "three"]);
    expect(quickNoteLines("   ")).toEqual([]);
  });

  it("writes into the seed paragraph and adds paragraphs after it; never over content", () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, seedUpdateForPage(PG));
    let n = 0;
    expect(writeNoteIntoDoc(doc, ["first", "", "third"], () => `blk-${++n}`)).toBe(true);
    expect(paragraphs(doc)).toEqual([
      { id: seedBlockIdForPage(PG), text: "first" },
      { id: "blk-1", text: "" },
      { id: "blk-2", text: "third" },
    ]);
    // Every paragraph has the seed paragraph's attributes (BlockNote's props).
    const group = doc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement;
    const attrs = group.toArray().map((b) => ((b as Y.XmlElement).get(0) as Y.XmlElement).getAttributes());
    expect(new Set(attrs.map((a) => JSON.stringify(a))).size).toBe(1);
    // A page with content is left alone.
    expect(writeNoteIntoDoc(doc, ["again"], () => "x")).toBe(false);
    expect(paragraphs(doc)).toHaveLength(3);
  });

  it("merges with the server's seed as one root", () => {
    const device = new Y.Doc();
    Y.applyUpdate(device, seedUpdateForPage(PG));
    writeNoteIntoDoc(device, ["hello"], () => "b");
    const server = new Y.Doc();
    Y.applyUpdate(server, seedUpdateForPage(PG));
    Y.applyUpdate(server, Y.encodeStateAsUpdate(device));
    expect(server.getXmlFragment(PAGE_DOC_FRAGMENT).length).toBe(1);
    expect(paragraphs(server)).toEqual([{ id: seedBlockIdForPage(PG), text: "hello" }]);
  });

  it("makes the page through the outbox and its text on the device, online", async () => {
    const pages = new FakePages();
    const outbox = outboxWith(pages);
    const unsent: string[] = [];
    const note = await createQuickNote(
      { outbox, userId: USR, orgId: ORG, seedUpdate: seedUpdateForPage, markUnsent: (id) => unsent.push(id), newPageId: () => NOTE },
      { title: " Groceries ", body: "eggs\nmilk" },
    );
    await settle();
    expect(note).toEqual({ pageId: NOTE, title: "Groceries", written: true });
    expect(pages.creates).toHaveLength(1);
    expect(pages.creates[0]!.body).toEqual({ id: NOTE, parentId: null, title: "Groceries" });
    expect(pages.creates[0]!.key).toMatch(/^kn-/);
    await expect(outbox.whenCreated(NOTE)).resolves.toBeUndefined();
    expect(unsent).toEqual([NOTE]);
    const copy = await readDeviceCopy(NOTE);
    expect(paragraphs(copy).map((p) => p.text)).toEqual(["eggs", "milk"]);
    expect(paragraphs(copy)[0]!.id).toBe(seedBlockIdForPage(NOTE));
    outbox.dispose();
  });

  it("offline: the create waits in the outbox and is sent once online", async () => {
    const pages = new FakePages();
    let isOnline = false;
    const store = new MemoryOutboxStore();
    const outbox = outboxWith(pages, store, () => isOnline);
    const pageId = "pg_fedcba98765443219edcba9876543210";
    const note = await createQuickNote(
      { outbox, userId: USR, orgId: ORG, seedUpdate: seedUpdateForPage, markUnsent: () => undefined, newPageId: () => pageId },
      { title: "Offline idea", body: "written on a plane" },
    );
    await settle();
    expect(note.written).toBe(true);
    expect(pages.creates).toHaveLength(0);
    const waiting = await store.list();
    expect(waiting.map((e) => e.op)).toEqual([{ kind: "page.create", id: pageId, parentId: null, title: "Offline idea" }]);
    expect(outbox.isPendingCreate(pageId)).toBe(true);
    expect(paragraphs(await readDeviceCopy(pageId)).map((p) => p.text)).toEqual(["written on a plane"]);

    isOnline = true;
    outbox.retryNow();
    await settle();
    expect(pages.creates.map((c) => c.body.id)).toEqual([pageId]);
    expect(pages.creates[0]!.key).toBe(waiting[0]!.idempotencyKey);
    expect(await store.list()).toEqual([]);
    outbox.dispose();
  });

  it("an empty body makes a page with the seed alone, not listed as unsent", async () => {
    const pages = new FakePages();
    const outbox = outboxWith(pages);
    const unsent: string[] = [];
    const pageId = "pg_00000000000040008000000000000abc";
    const note = await createQuickNote(
      { outbox, userId: USR, orgId: ORG, seedUpdate: seedUpdateForPage, markUnsent: (id) => unsent.push(id), newPageId: () => pageId },
      { title: "Just a title", body: "\n\n" },
    );
    await settle();
    expect(note.written).toBe(true);
    expect(unsent).toEqual([]);
    expect(paragraphs(await readDeviceCopy(pageId))).toEqual([{ id: seedBlockIdForPage(pageId), text: "" }]);
    outbox.dispose();
  });

  it("writes nothing to the device when the outbox refuses to store the create", async () => {
    const pageId = "pg_00000000000040008000000000000def";
    const unsent: string[] = [];
    await expect(
      createQuickNote(
        {
          outbox: { enqueue: () => Promise.reject(new Error("quota")) },
          userId: USR,
          orgId: ORG,
          seedUpdate: seedUpdateForPage,
          markUnsent: (id) => unsent.push(id),
          newPageId: () => pageId,
        },
        { title: "t", body: "b" },
      ),
    ).rejects.toThrow("quota");
    expect(unsent).toEqual([]);
    expect((await readDeviceCopy(pageId)).getXmlFragment(PAGE_DOC_FRAGMENT).length).toBe(0);
  });
});

describe("the window without a title bar (KL-6)", () => {
  it("is the one whose shell says so, and no other", () => {
    expect(hasOverlayTitleBar({ __KEEPER_DESKTOP__: { platform: "macos", titleBar: "overlay" } })).toBe(true);
    expect(hasOverlayTitleBar({ __KEEPER_DESKTOP__: { platform: "windows", titleBar: "system" } })).toBe(false);
    // A build from before.
    expect(hasOverlayTitleBar({ __KEEPER_DESKTOP__: { platform: "macos" } })).toBe(false);
    expect(hasOverlayTitleBar({ __KEEPER_DESKTOP__: "overlay" })).toBe(false);
    expect(hasOverlayTitleBar({ __TAURI_INTERNALS__: {} })).toBe(false);
    expect(hasOverlayTitleBar(null)).toBe(false);
  });
});
