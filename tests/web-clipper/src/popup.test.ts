// The popup's own document and script, against a made-up background worker.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { page } from "./dom";
import type { Place, PopupRequest } from "@web-clipper/messages";

const HTML = readFileSync(resolve(process.cwd(), "../../apps/web-clipper/static/popup.html"), "utf8");
const doc = page(HTML, "https://popup.test/popup.html");
const win = doc.defaultView!;
Object.assign(globalThis, { Option: win.Option });
win.HTMLElement.prototype.scrollIntoView = () => undefined;

const PLACES: Place[] = [{ id: "pg_1", title: "Reading list" }, { id: "pg_2", title: "Recipes" }];
const asked: PopupRequest[] = [];
let hold: Promise<void> = Promise.resolve();
let refuse = true;
(globalThis as Record<string, unknown>).chrome = {
  runtime: {
    getManifest: () => ({ host_permissions: [] }),
    sendMessage: async (r: PopupRequest) => {
      asked.push(r);
      if (r.type === "state") return { ok: true, value: { connected: true, workspaces: [{ id: "org_1", name: "Acme", slug: "acme" }], orgId: "org_1", places: {} } };
      if (r.type === "places") {
        await (r.query ? hold : undefined);
        return { ok: true, value: PLACES.filter((p) => p.title.toLowerCase().includes(r.query.toLowerCase())) };
      }
      return refuse ? { ok: false, error: "Try again." } : { ok: true, value: { url: "https://app.test/w/acme/p/pg_9", cut: false } };
    },
  },
  tabs: { query: async () => [{ id: 1, url: "https://news.test/a" }] },
  scripting: { executeScript: async () => [{ result: { url: "https://news.test/a", title: "Story", page: "Hi", selection: "Hi" } }] },
};
let granted = false;
const permissions: string[] = [];
let allow = true;
Object.assign((globalThis as unknown as { chrome: object }).chrome, {
  permissions: {
    contains: async () => granted,
    request: async ({ origins }: { origins: string[] }) => (permissions.push(`ask ${origins.join(" ")}`), (granted = allow)),
    remove: async () => (permissions.push("give back"), (granted = false), true),
  },
});
Object.assign(globalThis, { __APP_ORIGIN__: "https://app.test", __API_ORIGIN__: "https://api.test" });
await import("@web-clipper/popup");

const $ = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T;
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const key = (name: string) => $("search").dispatchEvent(new win.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
async function type(text: string) {
  $<HTMLInputElement>("search").value = text;
  $("search").dispatchEvent(new win.Event("input", { bubbles: true }));
}
await wait(20);

test("Enter before the search has answered picks nothing, not the first of the old list", async () => {
  expect($<HTMLInputElement>("search").value).toBe("Acme (top level)");
  $("search").focus();
  await wait(20);
  expect($("places").children).toHaveLength(3);
  let go = () => {};
  hold = new Promise((r) => (go = r));
  await type("reading");
  key("Enter");
  expect($<HTMLInputElement>("search").value).toBe("reading");
  await wait(250);
  key("Enter");
  expect($<HTMLInputElement>("search").value).toBe("reading");
  go();
  await wait(20);
  expect([...$("places").children].map((li) => li.textContent)).toEqual(["Reading list"]);
  key("Enter");
  expect($<HTMLInputElement>("search").value).toBe("Reading list");
  expect($("places").hidden).toBe(true);
});

test("a second try of the same clip has the same id; another title, place or part has its own", async () => {
  const save = async (button: string) => {
    $(button).click();
    await wait(20);
    const last = asked.at(-1) as Extract<PopupRequest, { type: "save" }>;
    expect(last.type).toBe("save");
    return last.id;
  };
  const first = await save("save-page");
  expect(first).toMatch(/^pg_[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/);
  expect(await save("save-page")).toBe(first);
  const part = await save("save-selection");
  expect(part).not.toBe(first);
  $<HTMLInputElement>("title").value = "Other";
  $("title").dispatchEvent(new win.Event("input", { bubbles: true }));
  const renamed = await save("save-page");
  expect(renamed).not.toBe(first);
  refuse = false;
  expect(await save("save-page")).toBe(renamed);
  expect($("saved").hidden).toBe(false);
  expect($("saved-to").textContent).toBe("Saved to Reading list");
});

test("every field has a name, and what happens is announced", () => {
  for (const id of ["workspace", "search", "title"]) expect(doc.querySelector(`label[for=${id}]`)?.textContent).toBeTruthy();
  expect($("search").getAttribute("aria-controls")).toBe("places");
  expect($("message").getAttribute("role")).toBe("status");
});

test("posting the recording notice is off until the person gives Meet's pages, and off again when taken back", async () => {
  const notice = $<HTMLInputElement>("notice");
  expect([$("notice-field").hidden, notice.checked]).toEqual([false, false]);
  allow = false;
  notice.click();
  await wait();
  expect(notice.checked).toBe(false);
  allow = true;
  notice.click();
  await wait();
  expect(notice.checked).toBe(true);
  notice.click();
  await wait();
  expect(notice.checked).toBe(false);
  const ask = "ask https://meet.google.com/* https://app.test/*";
  expect(permissions).toEqual([ask, ask, "give back"]);
});
