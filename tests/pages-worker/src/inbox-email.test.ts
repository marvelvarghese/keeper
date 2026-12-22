// KC-10: each new inbox item enqueues one email, keyed by the item, after the
// write; a failing send never fails the write.

import * as Y from "yjs";
import { BLOCKS_SCHEMA_VERSION } from "@saas/blocks/schema";
import { PAGE_DOC_FRAGMENT } from "@saas/contracts/pages";
import { getEditor } from "@pages-worker/doc/editor";
import { blockLink, emailSnippet } from "@pages-worker/inbox-email";
import { BUILDER, createWorld, fromBase64, OWNER, toBase64, VIEWER, type World } from "./harness.js";

let world: World;
let sent: Array<{ templateKey: string; to: string; key: string; data: Record<string, unknown>; actor: string | null }>;
let failSends = false;

const EMAILS: Record<string, string> = {
  [OWNER.subjectId]: "owner@example.com",
  [BUILDER.subjectId]: "builder@example.com",
  [VIEWER.subjectId]: "viewer@example.com",
};

beforeEach(() => {
  world = createWorld();
  sent = [];
  failSends = false;
  const env = world.env as unknown as Record<string, unknown>;
  env.APP_ORIGIN = "https://app.example";
  env.NOTIFICATIONS_WORKER = {
    fetch: async (_url: string, init: RequestInit) => {
      if (failSends) throw new Error("down");
      const body = JSON.parse(String(init.body)) as {
        templateKey: string;
        recipient: { address: string };
        idempotencyKey: string;
        templateData: Record<string, unknown>;
      };
      const headers = new Headers(init.headers);
      sent.push({
        templateKey: body.templateKey,
        to: body.recipient.address,
        key: body.idempotencyKey,
        data: body.templateData,
        actor: headers.get("x-internal-actor"),
      });
      return Response.json({ data: { notification: { id: "ntf_1" } } }, { status: 202 });
    },
  };
  env.IDENTITY_WORKER = {
    fetch: async (_url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("x-internal-caller")).toBe("pages-worker");
      const { userIds } = JSON.parse(String(init.body)) as { userIds: string[] };
      return Response.json({
        data: { users: userIds.filter((id) => EMAILS[id]).map((id) => ({ id, email: EMAILS[id], displayName: id === OWNER.subjectId ? "Olive Owner" : null })) },
      });
    },
  };
});
afterEach(() => world.close());

/** The sends run after the answer (waitUntil); let them land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

async function createPage(): Promise<string> {
  return (await world.call("POST", "/pages", { body: { title: "Trip plan" } })).body.data.page.id as string;
}

async function write(page: string, blocks: unknown[]): Promise<number> {
  const got = await world.call("GET", `/pages/${page}/doc`);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fromBase64(got.body.data.state as string));
  const before = Y.encodeStateVector(doc);
  (await getEditor()).blocksToYXmlFragment(blocks, doc.getXmlFragment(PAGE_DOC_FRAGMENT));
  const res = await world.call("POST", `/pages/${page}/doc`, {
    body: { update: toBase64(Y.encodeStateAsUpdate(doc, before)), schemaVersion: BLOCKS_SCHEMA_VERSION },
  });
  return res.status;
}

test("a page mention emails the person once, keyed by the item, with who, page, words and a link", async () => {
  const page = await createPage();
  const block = { id: "b1", type: "paragraph", content: ["Ask ", { type: "mention", props: { userId: BUILDER.subjectId } }, " about trains"] };
  expect(await write(page, [block])).toBe(200);
  await settle();
  const items = world.database.db.prepare("SELECT id FROM kp_inbox_items").all() as Array<{ id: string }>;
  expect(sent).toEqual([
    {
      templateKey: "page.mentioned",
      to: "builder@example.com",
      key: `page.mentioned:${items[0]!.id}`,
      actor: "pages-worker",
      data: expect.objectContaining({ actorName: "Olive Owner", pageTitle: "Trip plan", kind: "mention", snippet: "Ask about trains" }),
    },
  ]);
  // Writing again makes no item, so no email.
  expect(await write(page, [{ ...block, content: ["Ask ", { type: "mention", props: { userId: BUILDER.subjectId } }, " today"] }])).toBe(200);
  await settle();
  expect(sent).toHaveLength(1);
});

test("a comment mention and a reply send comment.created", async () => {
  const page = await createPage();
  const first = await world.call("POST", `/pages/${page}/comments`, {
    actor: VIEWER,
    body: { blockId: "b1", body: `Check @[${BUILDER.subjectId}] please` },
  });
  await world.call("POST", `/pages/${page}/comments`, { actor: BUILDER, body: { threadId: first.body.data.comment.id, body: "Done" } });
  await settle();
  expect(sent.map((s) => [s.templateKey, s.to, s.data.kind, s.data.snippet])).toEqual([
    ["comment.created", "builder@example.com", "comment", "Check @ please"],
    ["comment.created", "viewer@example.com", "reply", "Done"],
  ]);
});

test("a failing send never fails the write", async () => {
  failSends = true;
  const page = await createPage();
  expect(await write(page, [{ id: "b1", type: "paragraph", content: [{ type: "mention", props: { userId: BUILDER.subjectId } }] }])).toBe(200);
  await settle();
  expect(world.database.db.prepare("SELECT COUNT(*) AS n FROM kp_inbox_items").get()).toEqual({ n: 1 });
});

test("the link opens the block, or the thread for a comment; no origin, no link", () => {
  const page = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" as never;
  expect(blockLink("https://app.example/", "acme", page, "b 1", false)).toBe(
    "https://app.example/w/acme/p/pg_aaaaaaaabbbb4ccc8dddeeeeeeeeeeee#block-b%201",
  );
  expect(blockLink("https://app.example", "acme", page, "b1", true)).toMatch(/#thread-b1$/);
  expect(blockLink(undefined, "acme", page, "b1", false)).toBe("");
  expect(emailSnippet(`Hi @[usr_${"a".repeat(32)}]   there`)).toBe("Hi @ there");
});
