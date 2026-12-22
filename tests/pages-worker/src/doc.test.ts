import * as Y from "yjs";
import { PAGE_DOC_FRAGMENT, PAGE_DOC_MAX_BYTES, PAGE_VERSION_RETENTION } from "@saas/contracts/pages";
import { createPagesRepository, type PagesRepository } from "@saas/db/pages";
import {
  appendBlocksUpdate,
  buildAppendBlocksUpdate,
  mergeUpdate,
  readBlocks,
} from "@pages-worker/doc/merge";
import { inlineText, projectBlocks } from "@pages-worker/doc/project";
import {
  AGENT,
  BUILDER,
  ORG_A,
  OWNER,
  Tab,
  createWorld,
  executorFor,
  fromBase64,
  pageUuid,
  toBase64,
  type TestBlock,
  type World,
} from "./harness";

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

async function createPage(title = "Doc"): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

/** Save a tab's pending edits over HTTP and apply what the server sends back. */
async function save(tab: Tab, page: string, actor = OWNER): Promise<number> {
  const res = await world.call("POST", `/pages/${page}/doc`, {
    actor,
    body: { update: toBase64(tab.takeUpdate()), stateVector: toBase64(tab.stateVector()) },
  });
  expect(res.status).toBe(200);
  tab.receive(res.body.data.update);
  return res.body.data.seq as number;
}

/** Open a page in a new tab: load the stored document. */
async function open(page: string): Promise<Tab> {
  const res = await world.call("GET", `/pages/${page}/doc`);
  expect(res.status).toBe(200);
  const tab = new Tab();
  tab.receive(res.body.data.state);
  return tab;
}

/** Open a page and make its document exactly these blocks, saved. */
async function write(page: string, ...blocks: Parameters<Tab["replace"]>): Promise<Tab> {
  const tab = await open(page);
  await tab.replace(...blocks);
  await save(tab, page);
  return tab;
}

async function blockTexts(page: string): Promise<string[]> {
  const res = await world.call("GET", `/pages/${page}/blocks`);
  expect(res.status).toBe(200);
  return (res.body.data.blocks as Array<{ text: string }>).map((b) => b.text);
}

function versionStates(): string[] {
  return (world.database.db.prepare("SELECT state_b64 FROM kp_page_versions ORDER BY created_at, rowid").all() as Array<{ state_b64: string }>).map(
    (r) => r.state_b64,
  );
}
const newestState = () => versionStates().at(-1)!;
const oldestState = () => versionStates()[0]!;
/** The text of a stored state. */
function stateText(b64: string): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fromBase64(b64));
  return doc.getXmlFragment(PAGE_DOC_FRAGMENT).toString();
}

function versions(): Array<{ reason: string; actor: string; actor_type: string; created_at: string }> {
  return world.database.db
    .prepare("SELECT reason, actor, actor_type, created_at FROM kp_page_versions ORDER BY created_at, rowid")
    .all() as Array<{ reason: string; actor: string; actor_type: string; created_at: string }>;
}

describe("the document over HTTP", () => {
  it("starts seeded: one empty paragraph at seq 1, the same for every reader", async () => {
    const page = await createPage();
    const first = await open(page);
    const second = await open(page);
    expect(await first.texts()).toEqual([""]);
    expect((await first.blocks())[0]!.id).toBe((await second.blocks())[0]!.id);
    expect((await world.call("GET", `/pages/${page}/doc`)).body.data.seq).toBe(1);
  });

  it("answers an empty document at seq 0 for a page that has none", async () => {
    const page = await createPage();
    world.database.db.exec("DELETE FROM kp_page_docs; DELETE FROM kp_blocks;");
    const res = await world.call("GET", `/pages/${page}/doc`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ state: toBase64(Y.encodeStateAsUpdate(new Y.Doc())), seq: 0, schemaVersion: 1 });
    const blocks = await world.call("GET", `/pages/${page}/blocks`);
    expect(blocks.body.data).toEqual({ blocks: [], seq: 0 });

    // And the first merge on it starts from nothing.
    const tab = new Tab();
    await tab.append({ type: "paragraph", content: "first ever" });
    expect(await save(tab, page)).toBe(1);
    expect(await blockTexts(page)).toEqual(["first ever"]);
  });

  it("round-trips: merge an update, read the document and its blocks back", async () => {
    const page = await createPage();
    const tab = await open(page);
    await tab.replace(
      { type: "heading", props: { level: 2 }, content: "Plan" },
      { type: "paragraph", content: "First paragraph" },
    );

    const seq = await save(tab, page);
    expect(seq).toBe(2);

    // A second reader gets exactly the same document.
    const reader = await open(page);
    expect(await reader.texts()).toEqual(["Plan", "First paragraph"]);
    expect(toBase64(Y.encodeStateAsUpdate(reader.doc))).toBe(toBase64(Y.encodeStateAsUpdate(tab.doc)));

    const blocks = await world.call("GET", `/pages/${page}/blocks`);
    expect(blocks.body.data.seq).toBe(2);
    expect(blocks.body.data.blocks).toEqual([
      expect.objectContaining({ position: 0, depth: 0, parentId: null, type: "heading", text: "Plan" }),
      expect.objectContaining({ position: 1, depth: 0, parentId: null, type: "paragraph", text: "First paragraph" }),
    ]);
    expect(blocks.body.data.blocks[0].props).toMatchObject({ level: 2 });
    expect(blocks.body.data.blocks[0].id).toEqual((await tab.blocks())[0]!.id);
  });

  it("bumps the page's updated_at and updated_by, and seq by one per merge", async () => {
    const page = await createPage();
    const before = (await world.call("GET", `/pages/${page}`)).body.data.page;
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));

    const tab = await open(page);
    tab.type(0, "one");
    expect(await save(tab, page, BUILDER)).toBe(2);
    tab.type(0, " two");
    expect(await save(tab, page, BUILDER)).toBe(3);

    const after = (await world.call("GET", `/pages/${page}`)).body.data.page;
    expect(after.updatedBy).toBe(BUILDER.subjectId);
    expect(after.createdBy).toBe(OWNER.subjectId);
    expect(after.updatedAt > before.updatedAt).toBe(true);
    expect(await blockTexts(page)).toEqual(["one two"]);
  });

  it("writes the document, the page, the version and the projection in ONE batch", async () => {
    const page = await createPage();
    const tab = await open(page);
    tab.type(0, "atomic");
    world.database.batches.length = 0;
    await save(tab, page);

    // Exactly one batch for the merge: no statement of it ran on its own.
    expect(world.database.batches).toHaveLength(1);
    const tables = world.database.batches[0]!.map((sql) => /(?:INTO|UPDATE|FROM)\s+(kp_\w+)/.exec(sql)?.[1]);
    // KC-13: the checkpoint moved forward, the checkpoint started (if none
    // was moved), then the retention delete.
    expect(tables).toEqual([
      "kp_page_docs",
      "kp_pages",
      "kp_page_versions",
      "kp_page_versions",
      "kp_page_versions",
      "kp_blocks",
      "kp_blocks",
      // KC-8: kp_mentions is rebuilt with the projection.
      "kp_mentions",
      // KS-1: the full-text row and the links, from the same projection.
      "kp_search_docs",
      "kp_search_fts",
      "kp_search_fts",
      "kp_links",
      "kp_search_docs",
      // KB-4: the synced blocks the page shows, from the same projection.
      "kp_synced_blocks",
      "kp_synced_refs",
      "kp_synced_refs",
      "kp_synced_blocks",
      // KB-7: the page's reminders, from the same projection.
      "kp_reminders",
      "kp_reminders",
    ]);
  });

  it("writes nothing and keeps seq when the update changes nothing", async () => {
    const page = await createPage();
    const tab = await open(page);
    tab.type(0, "once");
    const update = toBase64(tab.takeUpdate());
    const first = await world.call("POST", `/pages/${page}/doc`, { body: { update } });
    expect(first.body.data.seq).toBe(2);

    world.database.batches.length = 0;
    // A replay of the same update, and an empty update.
    const replay = await world.call("POST", `/pages/${page}/doc`, { body: { update } });
    const empty = await world.call("POST", `/pages/${page}/doc`, {
      body: { update: toBase64(Y.encodeStateAsUpdate(new Y.Doc())) },
    });
    expect(replay.body.data.seq).toBe(2);
    expect(empty.body.data.seq).toBe(2);
    expect(world.database.batches).toHaveLength(0);
    expect(await blockTexts(page)).toEqual(["once"]);
  });

  it("returns the whole document when the caller sends no state vector", async () => {
    const page = await createPage();
    const tab = await open(page);
    tab.type(0, "everything");
    const res = await world.call("POST", `/pages/${page}/doc`, { body: { update: toBase64(tab.takeUpdate()) } });
    const fresh = new Tab();
    fresh.receive(res.body.data.update);
    expect(await fresh.texts()).toEqual(["everything"]);
  });

  it("validates the body", async () => {
    const page = await createPage();
    const cases: Array<[unknown, string]> = [
      [{}, "update"],
      [{ update: "" }, "update"],
      [{ update: "not base64 !!!" }, "update"],
      // Valid base64, but not a Yjs update.
      [{ update: toBase64(new Uint8Array([9, 9, 9, 250, 1, 2])) }, "update"],
      [{ update: "AAA=", stateVector: 12 }, "stateVector"],
      [{ update: "AAA=", stateVector: "***" }, "stateVector"],
    ];
    for (const [body, field] of cases) {
      const res = await world.call("POST", `/pages/${page}/doc`, { body });
      expect({ body, status: res.status }).toEqual({ body, status: 422 });
      expect(Object.keys((res.body.error?.details as { fields: object }).fields)).toEqual([field]);
    }
    expect((await world.call("POST", `/pages/${page}/doc`, { rawBody: "nope" })).status).toBe(422);
    // Nothing but the seed was ever written.
    expect((await world.call("GET", `/pages/${page}/doc`)).body.data.seq).toBe(1);
  });

  it("refuses to write to a page in the trash but still lets it be read", async () => {
    const page = await createPage();
    const tab = await write(page, { type: "paragraph", content: "kept" });
    await world.call("DELETE", `/pages/${page}`);

    tab.type(0, " and more");
    const res = await world.call("POST", `/pages/${page}/doc`, { body: { update: toBase64(tab.takeUpdate()) } });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("page_in_trash");

    expect((await world.call("GET", `/pages/${page}/doc`)).body.data.seq).toBe(2);
    expect(await blockTexts(page)).toEqual(["kept"]);
  });

  it("answers the baseline not_found for a page that does not exist", async () => {
    const ghost = "pg_00000000000000000000000000000000";
    for (const [method, path, body] of [
      ["GET", `/pages/${ghost}/doc`, undefined],
      ["POST", `/pages/${ghost}/doc`, { update: "AAA=" }],
      ["GET", `/pages/${ghost}/blocks`, undefined],
    ] as const) {
      const res = await world.call(method, path, { body });
      expect(res.status).toBe(404);
      expect(res.body.error?.code).toBe("not_found");
    }
  });
});

describe("two tabs, no live connection", () => {
  it("on a brand-new page both start from the seeded root, so both first edits land in one tree", async () => {
    const page = await createPage();
    const a = await open(page);
    const b = await open(page);
    a.type(0, "typed in A");
    await b.append({ type: "paragraph", content: "added in B" });
    await save(a, page);
    await save(b, page);
    await save(a, page);
    expect(await a.texts()).toEqual(["typed in A", "added in B"]);
    expect(await b.texts()).toEqual(["typed in A", "added in B"]);
    expect(a.doc.getXmlFragment(PAGE_DOC_FRAGMENT).length).toBe(1);
    expect(await blockTexts(page)).toEqual(["typed in A", "added in B"]);
  });

  it("WITHOUT the seed, two independent first writes would each create their own root", async () => {
    // This is the hazard seedDoc exists to remove, pinned down: neither update
    // is lost by the merge, but the document ends up with two roots and an
    // editor (and so the projection) reads only one of them.
    const page = await createPage();
    world.database.db.exec("DELETE FROM kp_page_docs; DELETE FROM kp_blocks;");
    const a = new Tab();
    const b = new Tab();
    await a.append({ type: "paragraph", content: "root made by A" });
    await b.append({ type: "paragraph", content: "root made by B" });
    await save(a, page);
    await save(b, page);

    const merged = await open(page);
    expect(merged.doc.getXmlFragment(PAGE_DOC_FRAGMENT).length).toBe(2);
    expect(await blockTexts(page)).toHaveLength(1);
  });

  it("converge by saving: each save returns what that tab lacks", async () => {
    const page = await createPage();
    await write(page, { type: "paragraph", content: "Shared start" });

    const a = await open(page);
    const b = await open(page);

    // Both edit before either saves.
    await a.append({ type: "paragraph", content: "from tab A" });
    b.type(0, " — edited in tab B");

    expect(await save(a, page)).toBe(3);
    // B's save carries B's edit up and brings A's block down.
    expect(await save(b, page)).toBe(4);
    expect(await b.texts()).toEqual(["Shared start — edited in tab B", "from tab A"]);

    // A has not heard of B's edit yet; its next save (even with nothing new) fetches it.
    expect(await a.texts()).toEqual(["Shared start", "from tab A"]);
    expect(await save(a, page)).toBe(4);
    expect(await a.texts()).toEqual(["Shared start — edited in tab B", "from tab A"]);

    expect(await blockTexts(page)).toEqual(["Shared start — edited in tab B", "from tab A"]);
    expect(toBase64(Y.encodeStateAsUpdate(a.doc))).toBe(toBase64(Y.encodeStateAsUpdate(b.doc)));
  });
});

describe("mergeUpdate under concurrency", () => {
  /**
   * Holds every `getPageDoc` until `readers` merges have all read, so they are
   * guaranteed to have read the SAME seq before any of them writes — the exact
   * overlap the optimistic check exists for.
   */
  function overlapping(repo: PagesRepository, readers: number) {
    let arrived = 0;
    let release!: () => void;
    const allRead = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const stats = { saves: 0, conflicts: 0 };
    const wrapped: PagesRepository = {
      ...repo,
      async getPageDoc(orgId, pageId) {
        const result = await repo.getPageDoc(orgId, pageId);
        arrived += 1;
        if (arrived <= readers) {
          if (arrived === readers) release();
          await allRead;
        }
        return result;
      },
      async saveDoc(input) {
        stats.saves += 1;
        const result = await repo.saveDoc(input);
        if (!result.ok && result.error.kind === "conflict") stats.conflicts += 1;
        return result;
      },
    };
    return { repo: wrapped, stats };
  }

  it("keeps both of two overlapping updates to one page", async () => {
    const page = await createPage();
    const pageId = pageUuid(page);
    await write(page, { type: "paragraph", content: "base" });

    const a = await open(page);
    const b = await open(page);
    await a.append({ type: "paragraph", content: "edit A" });
    await b.append({ type: "heading", content: "edit B" });

    const executor = executorFor(world.database);
    const { repo, stats } = overlapping(createPagesRepository(executor), 2);

    const [first, second] = await Promise.all([
      mergeUpdate(executor, { orgId: ORG_A, pageId, update: a.takeUpdate(), actor: OWNER }, { repo }),
      mergeUpdate(executor, { orgId: ORG_A, pageId, update: b.takeUpdate(), actor: BUILDER }, { repo }),
    ]);

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    // Both read seq 2. One wrote seq 3; the other lost the check, re-read and wrote seq 4.
    expect(stats).toEqual({ saves: 3, conflicts: 1 });
    expect([first.value.seq, second.value.seq].sort()).toEqual([3, 4]);

    // Both edits are in the stored document …
    const reader = await open(page);
    const texts = await reader.texts();
    expect(texts[0]).toBe("base");
    expect([...texts].sort()).toEqual(["base", "edit A", "edit B"]);
    // … and in the projection, which matches the document block for block.
    expect(await blockTexts(page)).toEqual(texts);
    expect((await world.call("GET", `/pages/${page}/doc`)).body.data.seq).toBe(4);
  });

  it("keeps all of five overlapping updates", async () => {
    const page = await createPage();
    const pageId = pageUuid(page);
    const executor = executorFor(world.database);
    const { repo, stats } = overlapping(createPagesRepository(executor), 5);

    const tabs = await Promise.all(
      [0, 1, 2, 3, 4].map(async (n) => {
        const tab = await open(page);
        await tab.append({ type: "paragraph", content: `writer ${n}` });
        return tab;
      }),
    );
    const results = await Promise.all(
      tabs.map((tab) => mergeUpdate(executor, { orgId: ORG_A, pageId, update: tab.takeUpdate(), actor: OWNER }, { repo })),
    );

    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.map((r) => (r.ok ? r.value.seq : -1)).sort()).toEqual([2, 3, 4, 5, 6]);
    // 5 + 4 + 3 + 2 + 1 attempts: each round one writer wins.
    expect(stats).toEqual({ saves: 15, conflicts: 10 });
    expect((await blockTexts(page)).sort()).toEqual(["", ...[0, 1, 2, 3, 4].map((n) => `writer ${n}`)]);
    expect(world.database.count("kp_page_docs")).toBe(1);
  });

  it("gives up with a conflict, having written nothing, when it never wins", async () => {
    const page = await createPage();
    const pageId = pageUuid(page);
    const executor = executorFor(world.database);
    const real = createPagesRepository(executor);
    let saves = 0;
    const repo: PagesRepository = {
      ...real,
      async saveDoc() {
        saves += 1;
        return { ok: false, error: { kind: "conflict", entity: "page_doc" } };
      },
    };
    const tab = await open(page);
    tab.type(0, "unlucky");
    const result = await mergeUpdate(executor, { orgId: ORG_A, pageId, update: tab.takeUpdate(), actor: OWNER }, { repo });
    expect(result).toEqual({ ok: false, error: "conflict" });
    expect(saves).toBe(5);
  });

  it("notices a page trashed between its read and its write", async () => {
    const page = await createPage();
    const pageId = pageUuid(page);
    const executor = executorFor(world.database);
    const real = createPagesRepository(executor);
    let trashed = false;
    const repo: PagesRepository = {
      ...real,
      async saveDoc(input) {
        if (!trashed) {
          trashed = true;
          await real.trashPage(ORG_A, pageId, new Date());
        }
        return real.saveDoc(input);
      },
    };
    const tab = await open(page);
    tab.type(0, "too late");
    const result = await mergeUpdate(executor, { orgId: ORG_A, pageId, update: tab.takeUpdate(), actor: OWNER }, { repo });
    expect(result).toEqual({ ok: false, error: "page_in_trash" });
    // Still only the seed: the losing batch wrote nothing at all.
    expect(world.database.count("kp_page_docs", "seq = 1")).toBe(1);
    expect(await blockTexts(page)).toEqual([""]);
  });
});

describe("versions", () => {
  const T0 = new Date("2026-03-01T10:00:00.000Z");
  const minutes = (n: number) => new Date(T0.getTime() + n * 60_000);

  async function mergeAt(page: string, tab: Tab, at: Date, actor = OWNER, checkpoint = false) {
    const result = await mergeUpdate(
      executorFor(world.database),
      { orgId: ORG_A, pageId: pageUuid(page), update: tab.takeUpdate(), actor },
      { now: () => at, checkpoint },
    );
    expect(result.ok).toBe(true);
  }

  const seconds = (n: number) => new Date(T0.getTime() + n * 1000);

  // KC-13: every save counts. Saves while someone types move their current
  // checkpoint forward; a pause of PAGE_VERSION_PAUSE_MS starts a new one.
  it("keeps one checkpoint per stretch of typing, moved forward by each save, and a new one after a pause", async () => {
    const page = await createPage();
    const tab = await open(page);
    expect(versions()).toEqual([]);

    // Typing, saved every two seconds: one checkpoint, at the last save, holding the last text.
    for (const [i, ch] of ["a", "b", "c"].entries()) {
      tab.type(0, ch);
      await mergeAt(page, tab, seconds(i * 2));
    }
    expect(versions().map((v) => [v.reason, v.created_at])).toEqual([["autosave", seconds(4).toISOString()]]);
    expect(stateText(newestState())).toContain(">abc<");

    // A pause of more than thirty seconds, then more typing: a second checkpoint.
    tab.type(0, "d");
    await mergeAt(page, tab, seconds(4 + 31));
    tab.type(0, "e");
    await mergeAt(page, tab, seconds(4 + 33));
    expect(versions().map((v) => [v.reason, v.created_at])).toEqual([
      ["autosave", seconds(4).toISOString()],
      ["autosave", seconds(37).toISOString()],
    ]);
    // The first checkpoint still holds what was there before the pause.
    expect(stateText(oldestState())).toContain(">abc<");
  });

  it("starts a new checkpoint when someone else writes in between", async () => {
    const page = await createPage();
    const tab = await open(page);
    tab.type(0, "a");
    await mergeAt(page, tab, seconds(0));
    tab.type(0, "b");
    await mergeAt(page, tab, seconds(2), BUILDER);
    tab.type(0, "c");
    await mergeAt(page, tab, seconds(4));
    expect(versions().map((v) => v.actor)).toEqual([OWNER.subjectId, BUILDER.subjectId, OWNER.subjectId]);
  });

  it("a save the person asks for (Cmd-S) is its own checkpoint, unless nothing changed", async () => {
    const page = await createPage();
    const tab = await open(page);
    tab.type(0, "a");
    await mergeAt(page, tab, seconds(0));
    tab.type(0, "b");
    await mergeAt(page, tab, seconds(1), OWNER, true);
    expect(versions().map((v) => v.reason)).toEqual(["autosave", "manual"]);
    // Saved again with nothing new: no third.
    await mergeAt(page, tab, seconds(2), OWNER, true);
    expect(versions()).toHaveLength(2);
    // Typing after a save starts a fresh autosave checkpoint.
    tab.type(0, "c");
    await mergeAt(page, tab, seconds(3));
    expect(versions().map((v) => v.reason)).toEqual(["autosave", "manual", "autosave"]);
  });

  it("snapshots every write by a non-human actor, with reason agent", async () => {
    const page = await createPage();
    const tab = await open(page);
    tab.type(0, "human");
    await mergeAt(page, tab, T0);

    tab.type(0, " + agent");
    await mergeAt(page, tab, minutes(1), AGENT);
    tab.type(0, " + agent again");
    await mergeAt(page, tab, minutes(2), AGENT);

    expect(versions().map((v) => [v.reason, v.actor, v.actor_type])).toEqual([
      ["autosave", OWNER.subjectId, "user"],
      ["agent", AGENT.subjectId, "service_principal"],
      ["agent", AGENT.subjectId, "service_principal"],
    ]);

    // KC-13: a person's edit after an agent's starts their own checkpoint.
    tab.type(0, " + human");
    await mergeAt(page, tab, minutes(3));
    expect(versions().map((v) => v.reason)).toEqual(["autosave", "agent", "agent", "autosave"]);
  });

  it("stores in each version the document as it was after that merge", async () => {
    const page = await createPage();
    const tab = await open(page);
    tab.type(0, "v1");
    await mergeAt(page, tab, T0);
    tab.type(0, " then v2");
    await mergeAt(page, tab, minutes(11));

    const rows = world.database.db
      .prepare("SELECT id, page_id, org_id, state_b64 FROM kp_page_versions ORDER BY created_at")
      .all() as Array<{ id: string; page_id: string; org_id: string; state_b64: string }>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ page_id: pageUuid(page), org_id: ORG_A });
    const texts = await Promise.all(
      rows.map(async (row) => {
        const restored = new Tab();
        restored.receive(row.state_b64);
        return (await restored.texts())[0];
      }),
    );
    expect(texts).toEqual(["v1", "v1 then v2"]);
  });

  it("keeps a page's newest versions and drops the rest in the batch that adds one", async () => {
    expect(PAGE_VERSION_RETENTION).toBe(100);
    const page = await createPage();
    const other = await createPage("Other");
    const executor = executorFor(world.database);
    const mergeKeeping = async (id: string, tab: Tab, at: Date) => {
      const result = await mergeUpdate(
        executor,
        { orgId: ORG_A, pageId: pageUuid(id), update: tab.takeUpdate(), actor: AGENT },
        { now: () => at, versionRetention: 3 },
      );
      expect(result.ok).toBe(true);
    };

    // Another page's versions are never counted against this one.
    const otherTab = await open(other);
    otherTab.type(0, "other");
    await mergeKeeping(other, otherTab, minutes(0));

    const tab = await open(page);
    for (let n = 1; n <= 6; n++) {
      tab.type(0, `${n}`);
      world.database.batches.length = 0;
      await mergeKeeping(page, tab, minutes(n));
      // Never more than three, and the trim rode in the merge's one batch.
      expect(world.database.count("kp_page_versions", `page_id = '${pageUuid(page)}'`)).toBe(Math.min(n, 3));
      expect(world.database.batches).toHaveLength(1);
    }

    const kept = world.database.db
      .prepare("SELECT created_at, state_b64 FROM kp_page_versions WHERE page_id = ? ORDER BY created_at")
      .all(pageUuid(page)) as Array<{ created_at: string; state_b64: string }>;
    expect(kept.map((row) => row.created_at)).toEqual([4, 5, 6].map((n) => minutes(n).toISOString()));
    const newest = new Tab();
    newest.receive(kept[2]!.state_b64);
    expect(await newest.texts()).toEqual(["123456"]);
    expect(world.database.count("kp_page_versions", `page_id = '${pageUuid(other)}'`)).toBe(1);
  });

  it("over HTTP, an agent's merge writes an agent version", async () => {
    const page = await createPage();
    const tab = await open(page);
    tab.type(0, "by an agent");
    await save(tab, page, AGENT);
    expect(versions().map((v) => v.reason)).toEqual(["agent"]);
  });
});

describe("doc_too_large", () => {
  it("refuses a merge whose document would exceed 1 MB, writing nothing", async () => {
    const page = await createPage();
    await write(page, { type: "paragraph", content: "small" });

    // Two updates that each fit but together do not.
    const half = "x".repeat(600_000);
    const tab = await open(page);
    await tab.append({ type: "paragraph", content: half });
    const first = tab.takeUpdate();
    expect(first.length).toBeLessThan(PAGE_DOC_MAX_BYTES);
    expect((await world.call("POST", `/pages/${page}/doc`, { body: { update: toBase64(first) } })).status).toBe(200);

    await tab.append({ type: "paragraph", content: half });
    const second = tab.takeUpdate();
    expect(second.length).toBeLessThan(PAGE_DOC_MAX_BYTES);
    const res = await world.call("POST", `/pages/${page}/doc`, { body: { update: toBase64(second) } });
    expect(res.status).toBe(413);
    expect(res.body.error?.code).toBe("doc_too_large");
    expect(res.body.error?.details).toEqual({ maxBytes: 1_048_576 });

    // The stored document is still the one before the refused merge.
    expect((await world.call("GET", `/pages/${page}/doc`)).body.data.seq).toBe(3);
    expect((await blockTexts(page)).map((text) => text.length)).toEqual([5, 600_000]);
  });

  it("refuses a body that declares more than the limit, without reading it", async () => {
    const page = await createPage();
    const res = await world.call("POST", `/pages/${page}/doc`, {
      rawBody: JSON.stringify({ update: "AAA=" }),
      headers: { "content-length": String(4 * 1_048_576) },
    });
    expect(res.status).toBe(413);
    expect(res.body.error?.code).toBe("doc_too_large");
    expect(res.body.error?.details).toEqual({ maxBytes: 1_048_576 });
  });

  it("stops reading a streamed body at the limit when no length is declared", async () => {
    const page = await createPage();
    // 256 MB on offer, 256 KB at a time, with no Content-Length.
    const pulled = { chunks: 0, cancelled: false };
    const chunk = new Uint8Array(262_144).fill(0x41);
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (pulled.chunks >= 1_024) return controller.close();
          pulled.chunks += 1;
          controller.enqueue(chunk);
        },
        cancel() {
          pulled.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const res = await world.call("POST", `/pages/${page}/doc`, { stream });
    expect(res.status).toBe(413);
    expect(res.body.error?.code).toBe("doc_too_large");
    // The cap is the base64 of 1 MB plus 256 KB of envelope: about 1.6 MB,
    // seven chunks. It never took the eighth, let alone the thousandth.
    expect(pulled.chunks).toBeLessThanOrEqual(8);
    expect(pulled.cancelled).toBe(true);
    expect((await world.call("GET", `/pages/${page}/doc`)).body.data.seq).toBe(1);
  });

  it("refuses a merge whose projection would not fit the one atomic batch", async () => {
    const page = await createPage();
    const executor = executorFor(world.database);
    const real = createPagesRepository(executor);
    const repo: PagesRepository = { ...real, saveDoc: async () => ({ ok: false, error: { kind: "too_large" } }) };
    const tab = await open(page);
    tab.type(0, "too many blocks, say");
    const result = await mergeUpdate(
      executor,
      { orgId: ORG_A, pageId: pageUuid(page), update: tab.takeUpdate(), actor: OWNER },
      { repo },
    );
    expect(result).toEqual({ ok: false, error: "doc_too_large" });
  });

  it("refuses an update that is itself over the limit before decoding it", async () => {
    const page = await createPage();
    const huge = toBase64(new Uint8Array(PAGE_DOC_MAX_BYTES + 1024));
    const res = await world.call("POST", `/pages/${page}/doc`, { body: { update: huge } });
    expect(res.status).toBe(413);
    expect(res.body.error?.code).toBe("doc_too_large");

    const direct = await mergeUpdate(executorFor(world.database), {
      orgId: ORG_A,
      pageId: pageUuid(page),
      update: new Uint8Array(PAGE_DOC_MAX_BYTES + 1),
      actor: OWNER,
    });
    expect(direct).toEqual({ ok: false, error: "doc_too_large" });
  });
});

describe("the block projection", () => {
  it("flattens nested blocks depth-first with parent, position and depth", async () => {
    const page = await createPage();
    const tab = await open(page);
    await tab.replace(
      { type: "heading", props: { level: 1 }, content: "Title" },
      {
        type: "bulletListItem",
        content: "parent",
        children: [
          {
            type: "bulletListItem",
            content: "child",
            children: [{ type: "checkListItem", props: { checked: true }, content: "grandchild" }],
          },
          { type: "bulletListItem", content: "second child" },
        ],
      },
      { type: "paragraph", content: "after" },
    );
    await save(tab, page);

    const res = await world.call("GET", `/pages/${page}/blocks`);
    const blocks = res.body.data.blocks as Array<{
      id: string;
      parentId: string | null;
      position: number;
      depth: number;
      type: string;
      text: string;
      props: Record<string, unknown>;
    }>;
    expect(blocks.map((b) => [b.position, b.depth, b.type, b.text])).toEqual([
      [0, 0, "heading", "Title"],
      [1, 0, "bulletListItem", "parent"],
      [2, 1, "bulletListItem", "child"],
      [3, 2, "checkListItem", "grandchild"],
      [4, 1, "bulletListItem", "second child"],
      [5, 0, "paragraph", "after"],
    ]);
    expect(blocks[2]!.parentId).toBe(blocks[1]!.id);
    expect(blocks[3]!.parentId).toBe(blocks[2]!.id);
    expect(blocks[4]!.parentId).toBe(blocks[1]!.id);
    expect(blocks[5]!.parentId).toBeNull();
    expect(blocks[3]!.props).toMatchObject({ checked: true });
    expect(new Set(blocks.map((b) => b.id)).size).toBe(6);
  });

  it("takes text from styled runs, links and table cells", async () => {
    const page = await createPage();
    const tab = await open(page);
    await tab.replace(
      {
        type: "paragraph",
        content: [
          { type: "text", text: "bold ", styles: { bold: true } },
          { type: "link", href: "https://example.test", content: "a link" },
          { type: "text", text: " tail", styles: {} },
        ],
      },
      { type: "table", content: { type: "tableContent", rows: [{ cells: ["a", "b"] }, { cells: ["c", "d"] }] } },
      { type: "codeBlock", props: { language: "ts" }, content: "const x = 1;" },
      { type: "image", props: { url: "https://example.test/a.png", caption: "a caption" } },
    );
    await save(tab, page);

    const blocks = (await world.call("GET", `/pages/${page}/blocks`)).body.data.blocks as Array<{
      type: string;
      text: string;
      props: Record<string, unknown>;
    }>;
    expect(blocks.map((b) => [b.type, b.text])).toEqual([
      ["paragraph", "bold a link tail"],
      ["table", "a\tb\nc\td"],
      ["codeBlock", "const x = 1;"],
      ["image", ""],
    ]);
    expect(blocks[3]!.props).toMatchObject({ url: "https://example.test/a.png", caption: "a caption" });
  });

  it("is replaced, not appended to, on every merge", async () => {
    const page = await createPage();
    const tab = await write(
      page,
      { type: "paragraph", content: "one" },
      { type: "paragraph", content: "two" },
      { type: "paragraph", content: "three" },
    );
    expect(world.database.count("kp_blocks")).toBe(3);

    // Delete the middle block in the tab.
    const group = tab.doc.getXmlFragment(PAGE_DOC_FRAGMENT).get(0) as Y.XmlElement;
    group.delete(1, 1);
    await save(tab, page);
    expect(await blockTexts(page)).toEqual(["one", "three"]);
    expect(world.database.count("kp_blocks")).toBe(2);
  });

  it("chunks a large projection across statements inside the one batch", async () => {
    const page = await createPage();
    const blocks = Array.from({ length: 2_000 }, (_, n) => ({ type: "paragraph", content: `p${n}` }));
    const tab = await open(page);
    await tab.replace(...blocks);
    world.database.batches.length = 0;
    await save(tab, page);

    // 2,000 blocks at 500 per statement: four inserts, all riding with the
    // document, the page and the version.
    expect(world.database.batches).toHaveLength(1);
    expect(world.database.batches[0]!.filter((sql) => /INSERT INTO kp_blocks/.test(sql))).toHaveLength(4);
    expect(world.database.batches[0]![0]).toMatch(/INSERT INTO kp_page_docs/);

    expect(world.database.count("kp_blocks")).toBe(2_000);
    const read = await readBlocks(executorFor(world.database), { orgId: ORG_A, pageId: pageUuid(page) });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.seq).toBe(2);
    expect(read.value.blocks.map((b) => b.position)).toEqual(blocks.map((_, n) => n));
    expect(read.value.blocks[1_999]!.text).toBe("p1999");
  });

  it("survives duplicate and missing block ids rather than failing the merge", () => {
    const rows = projectBlocks([
      { id: "same", type: "paragraph", content: "first", children: [] },
      { id: "same", type: "paragraph", content: "second", children: [{ type: "paragraph", content: "no id" }] },
      "not a block",
      { id: "", content: [{ type: "text", text: "typeless" }] },
    ]);
    expect(rows.map((r) => [r.id, r.parentId, r.position, r.depth, r.type, r.text])).toEqual([
      ["same", null, 0, 0, "paragraph", "first"],
      ["same~1", null, 1, 0, "paragraph", "second"],
      ["block-2", "same~1", 2, 1, "paragraph", "no id"],
      ["block-3", null, 3, 0, "unknown", "typeless"],
    ]);
    expect(projectBlocks("not a document")).toEqual([]);
    expect(inlineText(undefined)).toBe("");
    expect(inlineText([{ type: "mention", props: { user: "u" } }, "plain"])).toBe("plain");
  });

  it("never makes up an id that another block already has", () => {
    const ids = (document: unknown[]) => projectBlocks(document).map((row) => row.id);
    const block = (id?: string) => ({ ...(id === undefined ? {} : { id }), type: "paragraph", content: "x" });

    // The id it would make up for the third block is the first block's real id.
    expect(ids([block("a~2"), block("a"), block("a")])).toEqual(["a~2", "a", "a~2~1"]);
    // … and a later block may really be called what an earlier one was renamed to.
    expect(ids([block("a"), block("a"), block("a~1")])).toEqual(["a", "a~1", "a~1~2"]);
    // A block without an id next to one really called `block-1`.
    expect(ids([block("block-1"), block()])).toEqual(["block-1", "block-1~1"]);
    expect(ids([block(), block("block-0"), block("block-0")])).toEqual(["block-0", "block-0~1", "block-0~2"]);

    const many = ids([block("a~2"), block("a~2~1"), block("a"), block("a"), block("a"), block("a~2")]);
    expect(new Set(many).size).toBe(many.length);
  });

  it("reads the projection and its seq in one batch", async () => {
    const page = await createPage();
    await write(page, { type: "paragraph", content: "one" }, { type: "paragraph", content: "two" });
    world.database.batches.length = 0;
    const res = await world.call("GET", `/pages/${page}/blocks`);
    expect(res.body.data.seq).toBe(2);
    expect(res.body.data.blocks).toHaveLength(2);
    // Rows and seq come from one snapshot: no merge can land between them.
    expect(world.database.batches).toHaveLength(1);
    expect(world.database.batches[0]!.map((sql) => /FROM\s+(kp_\w+)/.exec(sql)?.[1])).toEqual([
      "kp_blocks",
      "kp_page_docs",
    ]);
  });

  it("stores a duplicated block id from a real merged document", async () => {
    const page = await createPage();
    const tab = await open(page);
    await tab.replace(
      { id: "dup", type: "paragraph", content: "left" },
      { id: "dup", type: "paragraph", content: "right" },
    );
    const res = await world.call("POST", `/pages/${page}/doc`, { body: { update: toBase64(tab.takeUpdate()) } });
    expect(res.status).toBe(200);
    expect(await blockTexts(page)).toEqual(["left", "right"]);
  });
});

describe("appendBlocksUpdate", () => {
  it("builds an update that appends blocks and merges like any other write", async () => {
    const page = await createPage();
    const pageId = pageUuid(page);
    const executor = executorFor(world.database);

    const first = await appendBlocksUpdate(executor, {
      orgId: ORG_A,
      pageId,
      blocks: [{ type: "heading", props: { level: 1 }, content: "From an agent" }],
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    // Built against the seeded document, and it wrote nothing by itself.
    expect(first.value.seq).toBe(1);
    expect((await world.call("GET", `/pages/${page}/doc`)).body.data.seq).toBe(1);
    const merged = await mergeUpdate(executor, { orgId: ORG_A, pageId, update: first.value.update, actor: AGENT });
    expect(merged.ok && merged.value.seq).toBe(2);

    // A person has the page open and is typing in the heading …
    const person = await open(page);
    person.type(1, " (seen)");

    // … while the agent appends two more blocks, one nested.
    const second = await appendBlocksUpdate(executor, {
      orgId: ORG_A,
      pageId,
      blocks: [
        { type: "paragraph", content: "second" },
        { type: "bulletListItem", content: "list", children: [{ type: "bulletListItem", content: "nested" }] },
      ],
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const full = (await world.call("GET", `/pages/${page}/doc`)).body.data.state as string;
    // A diff of the new blocks, not a rewrite of the page.
    expect(second.value.update.length).toBeLessThan(fromBase64(full).length + 400);
    expect((await mergeUpdate(executor, { orgId: ORG_A, pageId, update: second.value.update, actor: AGENT })).ok).toBe(true);

    // The person saves: their edit and the agent's blocks are all there, and
    // the heading is still ONE block with its original id.
    const headingId = (await person.blocks())[1]!.id;
    await save(person, page);
    const blocks = (await world.call("GET", `/pages/${page}/blocks`)).body.data.blocks as Array<{
      id: string;
      text: string;
      depth: number;
    }>;
    expect(blocks.map((b) => [b.depth, b.text])).toEqual([
      [0, ""],
      [0, "From an agent (seen)"],
      [0, "second"],
      [0, "list"],
      [1, "nested"],
    ]);
    expect(blocks[1]!.id).toBe(headingId);
    expect(await person.texts()).toEqual(["", "From an agent (seen)", "second", "list"]);
    expect(world.database.count("kp_page_versions", "reason = 'agent'")).toBe(2);
  });

  it("refuses a missing or trashed page, and blocks it cannot build", async () => {
    const executor = executorFor(world.database);
    const ghost = await appendBlocksUpdate(executor, {
      orgId: ORG_A,
      pageId: pageUuid("pg_00000000000000000000000000000000"),
      blocks: [{ type: "paragraph", content: "x" }],
    });
    expect(ghost).toEqual({ ok: false, error: "not_found" });

    const page = await createPage();
    const bad = await appendBlocksUpdate(executor, {
      orgId: ORG_A,
      pageId: pageUuid(page),
      blocks: [{ type: "no-such-block-type", content: "x" }],
    });
    expect(bad).toEqual({ ok: false, error: "invalid_update" });

    await world.call("DELETE", `/pages/${page}`);
    const trashed = await appendBlocksUpdate(executor, {
      orgId: ORG_A,
      pageId: pageUuid(page),
      blocks: [{ type: "paragraph", content: "x" }],
    });
    expect(trashed).toEqual({ ok: false, error: "page_in_trash" });
  });

  it("buildAppendBlocksUpdate leaves the existing blocks' identity alone", async () => {
    const tab = new Tab();
    await tab.append({ type: "paragraph", content: "kept" });
    const state = Y.encodeStateAsUpdate(tab.doc);
    const before = (await tab.blocks())[0]!.id;

    const update = await buildAppendBlocksUpdate(state, [{ type: "paragraph", content: "added" }]);
    tab.receive(update);
    const after = await tab.blocks();
    expect(after.map((b) => b.id)[0]).toBe(before);
    expect(await tab.texts()).toEqual(["kept", "added"]);
    expect(after[1]!.id).toEqual(expect.any(String));
  });
});

// The server's editor knows a fixed set of block types. A browser running a
// newer editor can store one it does not know; `makeUnknown` builds that. The
// editor's conversions DELETE such a node from the Yjs document they are given,
// so neither a merge nor an append may ever hand them the stored document.
describe("content the server's schema does not know", () => {
  const CALLOUT = '<futurewidget tone="warning">careful</futurewidget>';

  /** A page holding [paragraph "before", futurewidget "careful", paragraph "after"], saved by a person's tab. */
  async function pageWithCallout(): Promise<{ page: string; tab: Tab }> {
    const page = await createPage();
    const tab = await open(page);
    await tab.replace(
      { type: "paragraph", content: "before" },
      { type: "paragraph", content: "placeholder" },
      { type: "paragraph", content: "after" },
    );
    tab.makeUnknown(1, "futurewidget", "careful");
    expect(tab.markup()).toContain(CALLOUT);
    await save(tab, page);
    return { page, tab };
  }

  it("is stored untouched by a merge, and by reading the page", async () => {
    const { page } = await pageWithCallout();

    // The merge projected the document, and projecting did not strip it.
    expect((await open(page)).markup()).toContain(CALLOUT);
    // The projection lists what the server can read; reading it changes nothing.
    expect(await blockTexts(page)).toEqual(["before", "after"]);
    await world.call("GET", `/pages/${page}/blocks`);
    expect((await open(page)).markup()).toContain(CALLOUT);

    // A later merge by someone else keeps it too.
    const other = await open(page);
    other.type(0, " that");
    await save(other, page, BUILDER);
    const reader = await open(page);
    expect(reader.markup()).toContain(CALLOUT);
    expect(reader.markup()).toContain("before that");
  });

  it("survives an append: the update adds blocks and removes nothing", async () => {
    const { page, tab } = await pageWithCallout();
    const executor = executorFor(world.database);
    const pageId = pageUuid(page);
    const containers = (markup: string) => markup.match(/<blockcontainer id="[^"]+"/g) ?? [];
    const before = containers(tab.markup());
    expect(before).toHaveLength(3);

    const appended = await appendBlocksUpdate(executor, {
      orgId: ORG_A,
      pageId,
      blocks: [{ type: "paragraph", content: "from the agent" }],
    });
    expect(appended.ok).toBe(true);
    if (!appended.ok) return;
    const merged = await mergeUpdate(executor, { orgId: ORG_A, pageId, update: appended.value.update, actor: AGENT });
    expect(merged.ok).toBe(true);

    // The stored document: the callout, the three original blocks under their
    // original ids, and the new block after them.
    const stored = await open(page);
    expect(stored.markup()).toContain(CALLOUT);
    expect(containers(stored.markup()).slice(0, 3)).toEqual(before);
    expect(containers(stored.markup())).toHaveLength(4);
    expect(await blockTexts(page)).toEqual(["before", "after", "from the agent"]);

    // The person's tab, which never reloaded, gets the append and keeps its callout.
    tab.receive(appended.value.update);
    expect(tab.markup()).toContain(CALLOUT);
    expect(tab.markup()).toBe(stored.markup());
  });

  it("buildAppendBlocksUpdate deletes nothing from the document it is given", async () => {
    const tab = new Tab();
    await tab.replace({ type: "paragraph", content: "one" }, { type: "paragraph", content: "x" }, { type: "paragraph", content: "three" });
    tab.makeUnknown(1, "futurewidget", "careful");
    tab.takeUpdate();
    const state = Y.encodeStateAsUpdate(tab.doc);

    const update = await buildAppendBlocksUpdate(state, [{ type: "heading", content: "added" }]);
    // Applying it deletes nothing. (The update does carry the document's
    // delete set, as every Yjs diff does; the point is that it adds none.)
    let deleted = 0;
    tab.doc.on("afterTransaction", (transaction: Y.Transaction) => {
      deleted += transaction.deleteSet.clients.size;
    });
    tab.receive(update);
    expect(tab.markup()).toContain(CALLOUT);
    expect(deleted).toBe(0);
    expect(tab.markup()).toMatch(/one<\/paragraph>.*careful<\/futurewidget>.*three<\/paragraph>.*added<\/heading>/);
  });
});

describe("an append while a person types", () => {
  it("merges with the person's edit in either order, and both survive", async () => {
    const page = await createPage();
    const base = await write(
      page,
      { type: "paragraph", content: "zero" },
      { type: "paragraph", content: "one" },
      { type: "paragraph", content: "two" },
    );
    const state = Y.encodeStateAsUpdate(base.doc);
    const originalIds = (await base.blocks()).map((block) => block.id);

    // From the same starting document: a person types in block 1 …
    const human = new Tab();
    human.receive(state);
    human.type(1, " and a half");
    const humanUpdate = human.takeUpdate();
    // … and an agent appends.
    const agentUpdate = await buildAppendBlocksUpdate(state, [{ type: "paragraph", content: "appended" }]);

    const humanFirst = new Tab();
    humanFirst.receive(state);
    humanFirst.receive(humanUpdate);
    humanFirst.receive(agentUpdate);

    const agentFirst = new Tab();
    agentFirst.receive(state);
    agentFirst.receive(agentUpdate);
    agentFirst.receive(humanUpdate);

    for (const tab of [humanFirst, agentFirst]) {
      expect(await tab.texts()).toEqual(["zero", "one and a half", "two", "appended"]);
      expect((await tab.blocks()).map((block) => block.id).slice(0, 3)).toEqual(originalIds);
    }
    expect(humanFirst.markup()).toBe(agentFirst.markup());

    // And through the server, in the order that loses the race on purpose:
    // the agent builds its update, the person saves first, the agent merges.
    const executor = executorFor(world.database);
    const pageId = pageUuid(page);
    const built = await appendBlocksUpdate(executor, {
      orgId: ORG_A,
      pageId,
      blocks: [{ type: "paragraph", content: "appended" }],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    base.type(1, " and a half");
    await save(base, page);
    expect((await mergeUpdate(executor, { orgId: ORG_A, pageId, update: built.value.update, actor: AGENT })).ok).toBe(true);
    expect(await blockTexts(page)).toEqual(["zero", "one and a half", "two", "appended"]);
    const blocks = (await world.call("GET", `/pages/${page}/blocks`)).body.data.blocks as Array<{ id: string }>;
    expect(blocks.map((block) => block.id).slice(0, 3)).toEqual(originalIds);
  });

  it("carries nested blocks, props, styled text and links across intact", async () => {
    const tab = new Tab();
    await tab.replace({ type: "paragraph", content: "existing" });
    const state = Y.encodeStateAsUpdate(tab.doc);

    const appended = [
      { id: "given-id", type: "heading", props: { level: 3 }, content: "Title" },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "plain ", styles: {} },
          { type: "text", text: "bold", styles: { bold: true } },
          { type: "text", text: " and ", styles: {} },
          { type: "text", text: "both", styles: { italic: true, textColor: "red" } },
          { type: "link", href: "https://example.com/x", content: [{ type: "text", text: "a link", styles: {} }] },
        ],
      },
      {
        type: "bulletListItem",
        content: "outer",
        children: [
          {
            type: "bulletListItem",
            content: "middle",
            children: [{ type: "checkListItem", props: { checked: true }, content: "inner" }],
          },
        ],
      },
    ];

    // What the editor itself makes of those blocks, for comparison.
    const reference = new Tab();
    await reference.replace(...appended);
    const expected = await reference.blocks();

    tab.receive(await buildAppendBlocksUpdate(state, appended));
    const got = (await tab.blocks()).slice(1);

    const strip = (block: TestBlock): unknown => ({
      type: block.type,
      props: block.props,
      content: block.content,
      children: (block.children ?? []).map(strip),
    });
    expect(got.map(strip)).toEqual(expected.map(strip));
    expect(got[0]!.id).toBe("given-id");
    expect(got[0]!.props).toMatchObject({ level: 3 });
    expect(got[2]!.children![0]!.children![0]).toMatchObject({ type: "checkListItem", props: { checked: true } });
    expect(JSON.stringify(got[1]!.content)).toContain('"bold":true');
    expect(JSON.stringify(got[1]!.content)).toContain("https://example.com/x");
    // Every appended block has an id of its own.
    const ids = projectBlocks(await tab.blocks()).map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(6);
  });

  it("creates the root for a page that has no document yet, and appends nothing for no blocks", async () => {
    const fresh = new Tab();
    fresh.receive(await buildAppendBlocksUpdate(null, [{ type: "paragraph", content: "first ever" }]));
    expect(await fresh.texts()).toEqual(["first ever"]);
    expect(fresh.markup().match(/<blockgroup>/g)).toHaveLength(1);

    const state = Y.encodeStateAsUpdate(fresh.doc);
    const nothing = await buildAppendBlocksUpdate(state, []);
    const before = fresh.markup();
    fresh.receive(nothing);
    expect(fresh.markup()).toBe(before);
  });
});
