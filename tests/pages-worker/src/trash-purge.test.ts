import { purgeExpiredTrash } from "@pages-worker/trash/purge";
import { createSqlExecutor } from "@saas/db/d1";
import { asUuid } from "@saas/db/ids";
import { createPagesRepository } from "@saas/db/pages";
import { createWorld, type World } from "./harness.js";

// KG-30: pages in the trash for more than 30 days are deleted for good, daily.

let world: World;
beforeEach(() => {
  world = createWorld();
});
afterEach(() => {
  world.close();
});

const DAY = 24 * 60 * 60 * 1000;

async function page(title: string, parentId?: string): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title, ...(parentId ? { parentId } : {}) } });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

/** Put a page (and its subtree) in the trash, `days` ago. */
async function trashAgo(title: string, id: string, days: number): Promise<void> {
  expect((await world.call("DELETE", `/pages/${id}`)).status).toBe(200);
  const at = new Date(Date.now() - days * DAY).toISOString();
  world.database.db
    .prepare("UPDATE kp_pages SET trashed_at = ? WHERE trashed_root = (SELECT id FROM kp_pages WHERE title = ?)")
    .run(at, title);
}

describe("the daily trash purge", () => {
  it("deletes trees trashed more than 30 days ago, and only those", async () => {
    const old = await page("Old");
    await page("Old child", old);
    const recent = await page("Recent");
    const live = await page("Live");
    await trashAgo("Old", old, 31);
    await trashAgo("Recent", recent, 29);

    const summary = await purgeExpiredTrash(world.env);
    expect(summary).toEqual({ purged: 1, failed: 0 });
    expect(world.database.count("kp_pages")).toBe(2);
    expect((await world.call("GET", `/pages/${live}`)).status).toBe(200);
    const trash = await world.call("GET", "/trash");
    expect(trash.body.data.pages.map((p: { id: string }) => p.id)).toEqual([recent]);
  });

  it("records each purge as the system, in the audit log", async () => {
    const old = await page("Old");
    await trashAgo("Old", old, 40);
    await purgeExpiredTrash(world.env);
    const row = world.database.db
      .prepare("SELECT type, actor_type, actor_id FROM events_event_log WHERE type = 'page.purged'")
      .get() as { type: string; actor_type: string; actor_id: string };
    expect(row).toEqual({ type: "page.purged", actor_type: "system", actor_id: "pages-worker" });
    expect(world.database.count("events_audit_entries")).toBe(world.database.count("events_event_log"));
  });

  it("leaves a restored page alone and does nothing when nothing expired", async () => {
    const old = await page("Old");
    await trashAgo("Old", old, 45);
    expect((await world.call("POST", `/pages/${old}/restore`)).status).toBe(200);
    expect(await purgeExpiredTrash(world.env)).toEqual({ purged: 0, failed: 0 });
    expect((await world.call("GET", `/pages/${old}`)).status).toBe(200);
  });

  it("does not delete a page trashed again after the cutoff", async () => {
    const old = await page("Old");
    await trashAgo("Old", old, 40);
    // Restored and trashed again just now: the purge's cutoff protects it.
    const repo = createPagesRepository(createSqlExecutor(world.database.binding));
    const expired = await repo.listExpiredTrash(new Date(Date.now() - 30 * DAY), 10);
    if (!expired.ok) throw new Error("listExpiredTrash failed");
    expect(expired.value.map((p) => p.title)).toEqual(["Old"]);
    const listed = expired.value[0]!;
    world.database.db.prepare("UPDATE kp_pages SET trashed_at = ? WHERE title = 'Old'").run(new Date().toISOString());
    const purged = await repo.purgePageWithFiles(asUuid(listed.orgId), asUuid(listed.id), new Date(Date.now() - 30 * DAY));
    expect(purged.ok).toBe(false);
    expect(world.database.count("kp_pages")).toBe(1);
  });

  it("works through more than one list of expired pages, oldest first", async () => {
    for (let i = 0; i < 60; i += 1) {
      const id = await page(`P${i}`);
      await trashAgo(`P${i}`, id, 40 + (60 - i) / 100);
    }
    const summary = await purgeExpiredTrash(world.env);
    expect(summary).toEqual({ purged: 60, failed: 0 });
    expect(world.database.count("kp_pages")).toBe(0);
  });

  it("does nothing without a database", async () => {
    const rest = { ...world.env };
    delete rest.PLATFORM_DB;
    expect(await purgeExpiredTrash(rest)).toEqual({ purged: 0, failed: 0 });
  });
});
