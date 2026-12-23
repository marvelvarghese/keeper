// KS-9: publish to the web — the member's routes and the public route.

import { route } from "@pages-worker/router";
import { BUILDER, ORG_A, ORG_A_PUBLIC, OWNER, OWNER_KEY, createWorld, pageUuid, type World } from "./harness.js";

let world: World;
beforeEach(() => {
  world = createWorld();
  world.env.SYNC_WORKER = { fetch: async () => Response.json({ ok: true }) } as unknown as Fetcher;
});
afterEach(() => world.close());

async function createPage(title: string, parentId?: string, kind?: string): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title, ...(parentId ? { parentId } : {}), ...(kind ? { kind } : {}) } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

async function write(pageId: string, content: unknown, type = "paragraph"): Promise<void> {
  const res = await world.call("POST", `/pages/${pageId}/blocks`, { body: { blocks: [{ type, content }] } });
  expect(res.status).toBe(201);
}

async function publish(pageId: string, body?: unknown) {
  return world.call("PUT", `/pages/${pageId}/public-link`, body === undefined ? {} : { body });
}

/** The public route, as the edge forwards it: no actor headers unless a test forges them. */
async function visit(path: string, headers: Record<string, string> = {}) {
  const res = await route(new Request(`https://pages.internal/v1/public/pages/${path}`, { headers: { "x-request-id": "req_pub", ...headers } }), world.env);
  return { status: res.status, headers: res.headers, text: await res.text() };
}

const text = (t: string) => ({ type: "text", text: t, styles: {} });

describe("the member's routes", () => {
  test("publishing needs full access and a person; the slug is 22 base62 characters and stays put", async () => {
    const page = await createPage("Launch notes");
    expect((await publish(page)).status).toBe(200);
    expect((await world.call("PUT", `/pages/${page}/public-link`, { actor: BUILDER })).status).toBe(404);
    expect((await world.call("PUT", `/pages/${page}/public-link`, { actor: OWNER_KEY })).status).toBe(404);

    const first = (await world.call("GET", `/pages/${page}/public-link`)).body.data.publicLink;
    expect(first.slug).toMatch(/^[0-9A-Za-z]{22}$/);
    expect(first.indexable).toBe(false);
    const again = (await publish(page, { indexable: true })).body.data.publicLink;
    expect(again).toMatchObject({ slug: first.slug, indexable: true });
    // A member at edit sees whether it is published.
    expect((await world.call("GET", `/pages/${page}/public-link`, { actor: BUILDER })).body.data.publicLink.slug).toBe(first.slug);
    expect((await publish(page, { indexable: "yes" })).status).toBe(422);
  });

  test("slugs differ page to page", async () => {
    const slugs = new Set<string>();
    for (let i = 0; i < 20; i += 1) slugs.add((await publish(await createPage(`P${i}`))).body.data.publicLink.slug);
    expect(slugs.size).toBe(20);
  });

  test("a database or a row cannot be published", async () => {
    const db = await createPage("Table", undefined, "database");
    expect((await publish(db)).status).toBe(422);
  });

  test("unpublishing answers 404 at once", async () => {
    const page = await createPage("Gone soon");
    const slug = (await publish(page)).body.data.publicLink.slug as string;
    expect((await visit(slug)).status).toBe(200);
    expect((await world.call("DELETE", `/pages/${page}/public-link`, { actor: BUILDER })).status).toBe(404);
    expect((await world.call("DELETE", `/pages/${page}/public-link`)).body.data.removed).toBe(true);
    expect((await visit(slug)).status).toBe(404);
    // Trashing does the same.
    const other = await createPage("Trashed");
    const otherSlug = (await publish(other)).body.data.publicLink.slug as string;
    await world.call("DELETE", `/pages/${other}`);
    expect((await visit(otherSlug)).status).toBe(404);
  });
});

describe("the public route", () => {
  let root: string;
  let child: string;
  let hidden: string;
  let outside: string;
  let slug: string;

  beforeEach(async () => {
    root = await createPage("Public handbook");
    child = await createPage("Chapter one", root);
    hidden = await createPage("Hidden chapter", root);
    outside = await createPage("Internal roadmap");
    await world.call("PUT", `/pages/${hidden}/restriction`);
    await write(root, [text("Welcome <script>alert(1)</script> & hello")]);
    await write(root, [{ type: "pageLink", props: { pageId: child } }]);
    await write(root, [{ type: "pageLink", props: { pageId: outside } }]);
    await write(root, [{ type: "link", href: "javascript:alert(1)", content: [text("bad link")] }]);
    await write(root, [{ type: "link", href: "https://example.com/a?b=1", content: [text("good link")] }]);
    await write(root, [{ type: "mention", props: { userId: BUILDER.subjectId } }]);
    const blockId = (await world.call("GET", `/pages/${root}/blocks`)).body.data.blocks[0].id as string;
    await world.call("POST", `/pages/${root}/comments`, { body: { blockId, body: "private comment text" } });
    slug = (await publish(root)).body.data.publicLink.slug as string;
  });

  test("answers without a session, with noindex and a 60-second cache, and only what a visitor may see", async () => {
    const res = await visit(slug);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=60");
    const data = JSON.parse(res.text).data;
    expect(Object.keys(data).sort()).toEqual(["breadcrumb", "children", "html", "indexable", "page", "slug"]);
    expect(Object.keys(data.page).sort()).toEqual(["cover", "icon", "id", "title"]);
    expect(data.page).toMatchObject({ id: root, title: "Public handbook" });
    expect(data.children).toEqual([{ id: child, title: "Chapter one", icon: null }]);
    expect(data.breadcrumb).toEqual([]);
    expect(data.indexable).toBe(false);

    // The response-shape test: none of these anywhere in the answer.
    for (const secret of [
      ORG_A_PUBLIC,
      ORG_A,
      OWNER.subjectId,
      BUILDER.subjectId,
      "usr_",
      "org_",
      "private comment text",
      "Hidden chapter",
      hidden,
      "Internal roadmap",
      outside,
      "createdBy",
      "updatedBy",
    ]) {
      expect([secret, res.text.includes(secret)]).toEqual([secret, false]);
    }
  });

  test("the HTML escapes text, keeps only safe links and rewrites links inside the tree", async () => {
    const html = JSON.parse((await visit(slug)).text).data.html as string;
    expect(html).toContain("Welcome &lt;script&gt;alert(1)&lt;/script&gt; &amp; hello");
    expect(html).not.toContain("<script>");
    expect(html).toContain(`href="/s/${slug}/${child}"`);
    expect(html).toContain(">Chapter one</a>");
    expect(html).toContain("Page not published");
    expect(html).not.toContain("javascript:");
    expect(html).toContain(">bad link<");
    expect(html).toContain(`href="https://example.com/a?b=1"`);
  });

  test("a sub-page in the tree opens with its breadcrumb; anything else is 404", async () => {
    const sub = await visit(`${slug}/${child}`);
    expect(sub.status).toBe(200);
    const data = JSON.parse(sub.text).data;
    expect(data.page.title).toBe("Chapter one");
    expect(data.breadcrumb).toEqual([{ id: root, title: "Public handbook", icon: null }]);
    // The slug is random: change its last character to one it does not end in.
    const wrong = `${slug.slice(0, 21)}${slug.endsWith("x") ? "y" : "x"}`;
    for (const path of [`${slug}/${hidden}`, `${slug}/${outside}`, `${slug}/pg_nonsense`, "short", wrong, `${slug}/${child}/more`]) {
      const res = await visit(path);
      expect([path, res.status]).toEqual([path, 404]);
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
    }
  });

  test("a page below a restricted one is not in the tree even if it is not restricted itself", async () => {
    const below = await createPage("Below hidden", hidden);
    expect((await visit(`${slug}/${below}`)).status).toBe(404);
  });

  test("actor headers are never read: a forged one changes nothing", async () => {
    const plain = await visit(slug);
    const forged = await visit(slug, { "x-actor-subject-id": OWNER.subjectId, "x-actor-subject-type": "user" });
    expect(JSON.parse(forged.text).data).toEqual(JSON.parse(plain.text).data);
    expect((await visit(`${slug}/${hidden}`, { "x-actor-subject-id": OWNER.subjectId, "x-actor-subject-type": "user" })).status).toBe(404);
  });

  test("the owner's choice to allow search engines is passed on", async () => {
    await publish(root, { indexable: true });
    expect(JSON.parse((await visit(slug)).text).data.indexable).toBe(true);
  });

  test("an inline database shows its title and Not published; its rows are not public", async () => {
    const db = await world.call("POST", "/pages", { body: { kind: "database", title: "Prices", parentId: root } });
    const dbId = db.body.data.page.id as string;
    const row = (await world.call("POST", `/databases/${dbId}/rows`, { body: { title: "Row secret" } })).body.data.page.id as string;
    await world.call("POST", `/pages/${root}/blocks`, { body: { blocks: [{ type: "database", props: { databaseId: dbId, viewId: "" } }] } });
    const res = await visit(slug);
    const html = JSON.parse(res.text).data.html as string;
    expect(html).toContain("Prices");
    expect(html).toMatch(/not published/i);
    expect(res.text).not.toContain("Row secret");
    expect((await visit(`${slug}/${dbId}`)).status).toBe(404);
    expect((await visit(`${slug}/${row}`)).status).toBe(404);
    expect(pageUuid(row)).toBeTruthy();
  });
});

// ── The independent review of KS-9 ───────────────────────────

describe("KS-9 review", () => {
  test("an inline database shows no title when it is restricted, and a database block names no other page", async () => {
    const root = await createPage("Published");
    const db = (await world.call("POST", "/pages", { body: { kind: "database", title: "Restricted prices", parentId: root } })).body.data.page.id as string;
    const sibling = await createPage("Restricted sibling", root);
    await world.call("POST", `/pages/${root}/blocks`, { body: { blocks: [{ type: "database", props: { databaseId: db, viewId: "" } }] } });
    await world.call("POST", `/pages/${root}/blocks`, { body: { blocks: [{ type: "database", props: { databaseId: sibling, viewId: "" } }] } });
    await world.call("PUT", `/pages/${db}/restriction`);
    await world.call("PUT", `/pages/${sibling}/restriction`);
    const slug = (await publish(root)).body.data.publicLink.slug as string;
    const res = await visit(slug);
    expect(res.text).not.toContain("Restricted prices");
    expect(res.text).not.toContain("Restricted sibling");
    expect(JSON.parse(res.text).data.html).toMatch(/not published/i);
  });

  test("a guest holding full access cannot put a workspace page on the web", async () => {
    const page = await createPage("Shared with a guest");
    await world.call("PUT", `/pages/${page}/grants`, { body: { principal: { email: "guest@example.com" }, role: "full" } });
    const asGuest = { actor: { subjectId: "usr_00000000000000000000000000000005", subjectType: "user" as const }, headers: { "x-actor-email": "guest@example.com" } };
    expect((await world.call("GET", `/pages/${page}`, asGuest)).status).toBe(200);
    expect((await world.call("PUT", `/pages/${page}/public-link`, asGuest)).status).toBe(403);
  });

  test("purging a page removes its public link", async () => {
    const page = await createPage("To purge");
    await publish(page);
    await world.call("DELETE", `/pages/${page}`);
    expect((await world.call("DELETE", `/pages/${page}?permanent=1`)).status).toBe(200);
    const left = world.database.db.prepare("SELECT COUNT(*) AS n FROM kp_public_links WHERE page_id = ?").get(pageUuid(page)) as { n: number };
    expect(left.n).toBe(0);
  });
});
