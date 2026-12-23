import type { Captured } from "./capture.js";
import { newPageId } from "./messages.js";
import type { Place, PopupRequest, Reply, Saved, State } from "./messages.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const views = ["loading", "connect", "form", "saved"] as const;
function show(view: (typeof views)[number]): void {
  for (const v of views) $(v).hidden = v !== view;
}
function say(text: string): void {
  $("message").textContent = text;
}

async function ask<T>(request: PopupRequest): Promise<T> {
  const reply = (await chrome.runtime.sendMessage(request)) as Reply<T>;
  if (reply.ok) return reply.value;
  if (reply.signedOut) show("connect");
  throw new Error(reply.error);
}

let state: Extract<State, { connected: true }>;
let captured: Captured | null = null;
let place: Place | undefined;
/** One a clip, so that a second try of the same makes no second page. */
let ids = { page: newPageId(), selection: newPageId() };
const another = () => void (ids = { page: newPageId(), selection: newPageId() });

const orgId = () => $<HTMLSelectElement>("workspace").value;
const top = (): Place => ({ id: null, title: state.workspaces.find((w) => w.id === orgId())?.name ?? "Workspace" });

// ── Save to: a list with a search field over it ───────────────

const search = $<HTMLInputElement>("search");
const list = $<HTMLUListElement>("places");
let options: Place[] = [];
let active = -1;
let asked = 0;

function pick(next: Place): void {
  place = next;
  another();
  search.value = next.id === null ? `${next.title} (top level)` : next.title;
  close();
}
function close(): void {
  asked += 1;
  list.hidden = true;
  active = -1;
  search.setAttribute("aria-expanded", "false");
  search.removeAttribute("aria-activedescendant");
}
function mark(index: number): void {
  active = index;
  [...list.children].forEach((li, i) => li.setAttribute("aria-selected", String(i === index)));
  const li = list.children[index];
  if (li) {
    search.setAttribute("aria-activedescendant", li.id);
    li.scrollIntoView({ block: "nearest" });
  }
}
async function look(query: string): Promise<void> {
  const mine = (asked += 1);
  try {
    const found = await ask<Place[]>({ type: "places", orgId: orgId(), query });
    if (mine !== asked) return;
    options = query ? found : [top(), ...found];
    list.replaceChildren(
      ...options.map((p, i) => {
        const li = document.createElement("li");
        li.id = `place-${i}`;
        li.role = "option";
        li.textContent = p.id === null ? `${p.title} (top level)` : `${p.icon && !p.icon.includes(":") ? `${p.icon} ` : ""}${p.title}`;
        // Before the field loses focus, which closes the list.
        li.addEventListener("mousedown", (e) => (e.preventDefault(), pick(p)));
        return li;
      }),
    );
    if (options.length === 0) {
      const li = document.createElement("li");
      li.className = "none";
      li.textContent = "No pages found";
      list.replaceChildren(li);
    }
    list.hidden = false;
    search.setAttribute("aria-expanded", "true");
    if (options.length > 0) mark(0);
  } catch (err) {
    if (mine === asked) say((err as Error).message);
  }
}
let typing: ReturnType<typeof setTimeout> | undefined;
search.addEventListener("focus", () => (search.select(), void look("")));
search.addEventListener("blur", () => (clearTimeout(typing), pickAgain()));
search.addEventListener("input", () => {
  clearTimeout(typing);
  // What the list still shows, or is about to, is not what was typed: Enter must not pick from it.
  options = [];
  close();
  typing = setTimeout(() => void look(search.value.trim()), 200);
});
/** Left without a choice: what was chosen stays. */
function pickAgain(): void {
  if (place) search.value = place.id === null ? `${place.title} (top level)` : place.title;
  close();
}
search.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !list.hidden) {
    e.preventDefault();
    pickAgain();
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (list.hidden) void look("");
    else if (options.length > 0) mark((active + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
  } else if (e.key === "Enter") {
    e.preventDefault();
    const chosen = options[active];
    if (!list.hidden && chosen) pick(chosen);
  }
});

// ── Saving ────────────────────────────────────────────────────

const title = $<HTMLInputElement>("title");
const savePage = $<HTMLButtonElement>("save-page");
const saveSelection = $<HTMLButtonElement>("save-selection");

function busy(on: boolean): void {
  savePage.disabled = on || !captured;
  saveSelection.disabled = on || !captured?.selection;
}
async function save(what: "page" | "selection"): Promise<void> {
  const to = place;
  if (!captured || !to) return;
  busy(true);
  say("Saving…");
  try {
    const saved = await ask<Saved>({ type: "save", orgId: orgId(), place: to, title: title.value.trim() || captured.title, url: captured.url, body: captured[what] ?? "", id: ids[what] });
    say(saved.cut ? "The page was long, so only its start was saved." : "");
    $("saved-to").textContent = `Saved to ${to.title}`;
    $<HTMLAnchorElement>("open").href = saved.url;
    show("saved");
    $("open").focus();
  } catch (err) {
    say((err as Error).message);
    busy(false);
  }
}
$("form").addEventListener("submit", (e) => (e.preventDefault(), void save("page")));
saveSelection.addEventListener("click", () => void save("selection"));
title.addEventListener("input", another);

$("connect-button").addEventListener("click", () => {
  // Asked first thing: a browser that has not granted these (Firefox) only asks right after a click.
  chrome.permissions
    .request({ origins: chrome.runtime.getManifest().host_permissions ?? [] })
    .then((granted) => (granted ? ask({ type: "connect" }).then(() => window.close()) : say("The clipper needs that permission to reach Memorize.")))
    .catch((err: Error) => say(err.message));
});
$("disconnect").addEventListener("click", () => {
  void ask({ type: "disconnect" })
    .then(() => show("connect"))
    .catch((err: Error) => say(err.message));
});

// ── In Google Meet: who speaks, and the recording notice ──────

const meetUses = { names: $<HTMLInputElement>("names-on"), notice: $<HTMLInputElement>("notice-on") };
type MeetUse = keyof typeof meetUses;
/** As the background worker last said: what the other one was when one is clicked. */
const on: Record<MeetUse, boolean> = { names: false, notice: false };

async function showUse(use: MeetUse): Promise<void> {
  meetUses[use].checked = on[use] = await ask<boolean>({ type: use });
}
for (const use of ["names", "notice"] as const) {
  meetUses[use].addEventListener("change", () => {
    const box = meetUses[use];
    let work: Promise<boolean>;
    if (box.checked) {
      // Sent before the browser asks, which may close this popup; and not waited
      // for, since a browser may ask only right after the click.
      const noted = ask<void>({ type: `${use}-asked`, other: on[use === "names" ? "notice" : "names"] });
      work = chrome.permissions
        .request({ origins: chrome.runtime.getManifest().optional_host_permissions ?? [] })
        .then((granted) => noted.then(() => ask<boolean>({ type: granted ? `${use}-set` : `${use}-off` })));
    } else work = ask<boolean>({ type: `${use}-off` });
    work.then(
      (now) => void (box.checked = on[use] = now),
      (err: Error) => {
        say(err.message);
        // As it is, not as it was: the permission may have been given.
        void showUse(use);
      },
    );
  });
}
async function showMeet(): Promise<void> {
  await Promise.all([showUse("names"), showUse("notice")]);
  // Not in Firefox: a tab's sound can't be recorded there, so there is no call to name.
  $("names").hidden = "browser_specific_settings" in chrome.runtime.getManifest();
  $("meet").hidden = false;
}
void showMeet().catch(() => undefined);

/** Reads the tab. Null where a clipper may not: the browser's own pages, and its shop. */
async function captureTab(): Promise<Captured | null> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined || !/^https?:/.test(tab.url ?? "")) return null;
    const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["capture.js"] });
    return (result?.result as Captured | undefined) ?? null;
  } catch {
    return null;
  }
}

async function start(): Promise<void> {
  const [now, page] = await Promise.all([ask<State>({ type: "state" }), captureTab()]);
  if (!now.connected) return show("connect");
  state = now;
  captured = page;
  const workspace = $<HTMLSelectElement>("workspace");
  workspace.replaceChildren(...now.workspaces.map((w) => new Option(w.name, w.id, false, w.id === now.orgId)));
  $("workspace-field").hidden = now.workspaces.length < 2;
  const remembered = () => pick(state.places[orgId()] ?? top());
  workspace.addEventListener("change", remembered);
  show("form");
  if (now.workspaces.length === 0) {
    busy(true);
    return say("You're not in a workspace yet. Create one in Memorize first.");
  }
  remembered();
  title.value = page?.title ?? "";
  busy(false);
  if (page) savePage.focus();
  else say("This page can't be saved.");
}
start().catch((err: Error) => {
  $("loading").hidden = true;
  say(err.message);
});
