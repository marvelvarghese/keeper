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
let grant = false;
const wantedNow: unknown[] = [];
(globalThis as Record<string, unknown>).chrome = {
  runtime: {
    getManifest: () => ({ host_permissions: [], optional_host_permissions: ["https://meet.google.com/*"] }),
    sendMessage: async (r: PopupRequest) => {
      asked.push(r);
      if (r.type === "state") return { ok: true, value: { connected: true, workspaces: [{ id: "org_1", name: "Acme", slug: "acme" }], orgId: "org_1", places: {} } };
      if (r.type === "notice" || r.type === "notice-off" || r.type === "names-asked" || r.type === "notice-asked" || r.type === "names" || r.type === "names-off") return { ok: true, value: false };
      if (r.type === "names-set" || r.type === "notice-set") return { ok: true, value: true };
      if (r.type === "places") {
        await (r.query ? hold : undefined);
        return { ok: true, value: PLACES.filter((p) => p.title.toLowerCase().includes(r.query.toLowerCase())) };
      }
      return refuse ? { ok: false, error: "Try again." } : { ok: true, value: { url: "https://app.test/w/acme/p/pg_9", cut: false } };
    },
  },
  permissions: { request: async (wanted: unknown) => (wantedNow.push(wanted), grant) },
  tabs: { query: async () => [{ id: 1, url: "https://news.test/a" }] },
  scripting: { executeScript: async () => [{ result: { url: "https://news.test/a", title: "Story", page: "Hi", selection: "Hi" } }] },
};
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

test("names from Google Meet are off until they are turned on and the browser agrees", async () => {
  const box = $<HTMLInputElement>("names-on");
  expect([$("names").hidden, box.checked]).toEqual([false, false]);
  const click = async () => (box.click(), wait(10));
  await click();
  expect([box.checked, wantedNow]).toEqual([false, [{ origins: ["https://meet.google.com/*"] }]]);
  grant = true;
  await click();
  expect(box.checked).toBe(true);
  await click();
  expect([box.checked, asked.at(-1)]).toEqual([false, { type: "names-off" }]);
});

test("the recording notice is a choice of its own, and what was on besides is said before the browser asks", async () => {
  const [names, notice] = [$<HTMLInputElement>("names-on"), $<HTMLInputElement>("notice-on")];
  expect(notice.checked).toBe(false);
  grant = true;
  names.click();
  await wait(10);
  asked.length = 0;
  notice.click();
  // Already sent, before anyone could answer the browser.
  expect(asked).toEqual([{ type: "notice-asked", other: true }]);
  await wait(10);
  expect([notice.checked, asked.at(-1)]).toEqual([true, { type: "notice-set" }]);
  notice.click();
  await wait(10);
  expect([notice.checked, names.checked, asked.at(-1)]).toEqual([false, true, { type: "notice-off" }]);
  grant = false;
  notice.click();
  await wait(10);
  expect([notice.checked, asked.at(-1)]).toEqual([false, { type: "notice-off" }]);
});

test("the other one is as it was clicked, also before the worker has answered", async () => {
  const [names, notice] = [$<HTMLInputElement>("names-on"), $<HTMLInputElement>("notice-on")];
  grant = true;
  if (!names.checked) names.click();
  await wait(10);
  expect([names.checked, notice.checked]).toEqual([true, false]);
  asked.length = 0;
  names.click();
  notice.click();
  expect(asked).toEqual([{ type: "names-off" }, { type: "notice-asked", other: false }]);
  await wait(10);
});
