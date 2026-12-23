// The background worker: keeps the session, and is the only part that calls
// the API with it. It may be stopped between any two messages, so what it
// must remember is in storage.

import { CLIPPER_CONNECT_PATH, isClipperNonce } from "@saas/contracts/clipper";
import type { ListOrganizationsResponse } from "@saas/contracts/membership";
import type { PublicPage } from "@saas/contracts/pages";
import { API_ORIGIN, APP_ORIGIN } from "./config.js";
import { clipMarkdown } from "./clip.js";
import { newPageId } from "./messages.js";
import { choose, follow, isOn, turnOff } from "./meet-access.js";
import { meetNames } from "./names.js";
import { postNotice } from "./notices.js";
import type { ConnectRequest, NoticeRequest, Place, PopupRequest, Reply, Saved, State } from "./messages.js";

/** A connect that was started: its page may be signed in to first. */
interface Pending {
  nonce: string;
  tabId: number;
  until: number;
}
interface Stored {
  token?: string;
  pending?: Pending;
  orgId?: string;
  places?: Record<string, Place>;
}
const PENDING_MS = 30 * 60_000;

const read = () => chrome.storage.local.get(["token", "pending", "orgId", "places"]) as Promise<Stored>;
const write = (values: Stored) => chrome.storage.local.set(values);

// Pages the clipper reads run its script beside their own: they get no storage.
void chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });

/** Something to tell the person. */
class Told extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly signedOut = false,
  ) {
    super(message);
  }
}

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const { token } = await read();
  if (!token) throw new Told("Connect the clipper to Memorize first.", 401, true);
  let res: Response;
  try {
    res = await fetch(`${API_ORIGIN}${path}`, {
      method,
      credentials: "omit",
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Told("Memorize can't be reached. Check your connection and try again.");
  }
  if (res.status === 401) {
    // The edge says this too while it can't look the token up, so it is kept and tried again next time.
    throw new Told("Memorize didn't accept the connection. Try again, or Connect again.", 401, true);
  }
  if (!res.ok) throw new Told("Memorize couldn't do that. Try again.", res.status);
  return ((await res.json()) as { data: T }).data;
}

async function state(): Promise<State> {
  const stored = await read();
  if (!stored.token) return { connected: false };
  try {
    const { organizations } = await api<ListOrganizationsResponse>("GET", "/v1/organizations");
    const workspaces = organizations.map(({ id, name, slug }) => ({ id, name, slug }));
    const orgId = workspaces.find((w) => w.id === stored.orgId)?.id ?? workspaces[0]?.id ?? null;
    return { connected: true, workspaces, orgId, places: stored.places ?? {} };
  } catch (err) {
    if (err instanceof Told && err.signedOut) return { connected: false };
    throw err;
  }
}

async function connect(): Promise<void> {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  // Opened empty first, so that the nonce is stored before its page can ask.
  const tab = await chrome.tabs.create({ url: "about:blank" });
  if (tab.id === undefined) throw new Told("The browser didn't open a tab. Try again.");
  await write({ pending: { nonce, tabId: tab.id, until: Date.now() + PENDING_MS } });
  await chrome.tabs.update(tab.id, { url: `${APP_ORIGIN}${CLIPPER_CONNECT_PATH}?nonce=${nonce}` });
}

async function disconnect(): Promise<void> {
  // Signed out in Keeper too. If that fails, Settings still lists it.
  await api("POST", "/v1/auth/logout").catch(() => undefined);
  // What was chosen for Google Meet is this browser's, not the account's, and stays: without it the access left would say names are on.
  const { meet, notices } = await chrome.storage.local.get(["meet", "notices"]);
  await chrome.storage.local.clear();
  if (meet) await chrome.storage.local.set({ meet, ...(notices ? { notices } : {}) });
}

async function places(orgId: string, query: string): Promise<Place[]> {
  const q = query.trim().slice(0, 200);
  const path = `/v1/organizations/${encodeURIComponent(orgId)}/pages?${q ? `q=${encodeURIComponent(q)}&limit=20` : "all=1&limit=50"}`;
  const { pages } = await api<{ pages: PublicPage[] }>("GET", path);
  // A database takes rows, and a row's own pages are out of the way there.
  return pages.filter((p) => p.kind === "page").map((p) => ({ id: p.id, title: p.title || "Untitled", icon: p.icon }));
}

async function save(r: Extract<PopupRequest, { type: "save" }>): Promise<Saved> {
  const { workspaces } = (await state()) as Extract<State, { connected: true }>;
  const slug = workspaces?.find((w) => w.id === r.orgId)?.slug;
  if (!slug) throw new Told("You're no longer in that workspace. Pick another.");
  // Blocks are counted roughly here and exactly there, so a page it finds too long is tried shorter.
  const shares = [1, 0.5, 0.2];
  let { id } = r;
  for (let i = 0; i < shares.length; ) {
    const { markdown, cut } = clipMarkdown(r.url, r.body, shares[i]);
    try {
      const { page } = await api<{ page: PublicPage }>("POST", `/v1/organizations/${encodeURIComponent(r.orgId)}/pages`, {
        id,
        title: r.title.trim().slice(0, 500),
        parentId: r.place.id,
        content: { markdown },
      });
      const stored = await read();
      await write({ orgId: r.orgId, places: { ...stored.places, [r.orgId]: r.place } });
      return { url: `${APP_ORIGIN}/w/${encodeURIComponent(slug)}/p/${page.id}`, cut };
    } catch (err) {
      if (err instanceof Told && (err.status === 403 || err.status === 404)) throw new Told(`You can't add pages to ${r.place.title}. Pick another place.`);
      if (!(err instanceof Told)) throw err;
      if (err.status === 409 && id === r.id) {
        // A try before this one left its page in the trash, or found its place taken: nothing was kept.
        id = newPageId();
        continue;
      }
      if (err.status !== 422 && err.status !== 413) throw err;
      i += 1;
    }
  }
  throw new Told("Memorize couldn't take this page. Try saving a selection.");
}

function fromPopup(r: PopupRequest): Promise<unknown> {
  switch (r.type) {
    case "state":
      return state();
    case "names":
    case "notice":
      return isOn(r.type);
    case "names-asked":
      return choose("names", r.other);
    case "notice-asked":
      return choose("notice", r.other);
    case "names-set":
      return follow("names");
    case "notice-set":
      return follow("notice");
    case "names-off":
      return turnOff("names");
    case "notice-off":
      return turnOff("notice");
    case "connect":
      return connect();
    case "disconnect":
      return disconnect();
    case "places":
      return places(r.orgId, r.query);
    case "save":
      return save(r);
  }
}

/** Whether this is the page the last Connect opened, and with its nonce. */
async function expected(nonce: unknown, sender: chrome.runtime.MessageSender): Promise<boolean> {
  const { pending } = await read();
  return !!pending && isClipperNonce(nonce) && nonce === pending.nonce && sender.tab?.id === pending.tabId && Date.now() < pending.until;
}

async function fromConnectPage(r: ConnectRequest, sender: chrome.runtime.MessageSender): Promise<boolean> {
  if (!(await expected(r.nonce, sender))) return false;
  if (r.type === "opened") return true;
  if (r.type !== "token" || typeof r.token !== "string" || !/^[\w.-]{16,512}$/.test(r.token)) return false;
  const before = (await read()).token;
  await write({ token: r.token });
  // Used once.
  await chrome.storage.local.remove("pending");
  // The one it takes the place of would stay in Connected apps for months.
  if (before && before !== r.token) void fetch(`${API_ORIGIN}/v1/auth/logout`, { method: "POST", credentials: "omit", headers: { authorization: `Bearer ${before}` } }).catch(() => undefined);
  return true;
}

chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !sender.url) return false;
  const from = new URL(sender.url);
  const reply = (work: Promise<unknown>) => {
    work.then(
      (value) => respond({ ok: true, value } satisfies Reply<unknown>),
      (err: unknown) => respond({ ok: false, error: err instanceof Told ? err.message : "Something went wrong. Try again.", ...(err instanceof Told && err.signedOut ? { signedOut: true as const } : {}) } satisfies Reply<unknown>),
    );
    return true;
  };
  if (sender.url.split(/[?#]/)[0] === chrome.runtime.getURL("popup.html")) return reply(fromPopup(message as PopupRequest));
  if (from.origin === APP_ORIGIN && from.pathname === CLIPPER_CONNECT_PATH && sender.frameId === 0) return reply(fromConnectPage(message as ConnectRequest, sender));
  // From names-bridge.ts, on any other page of the app.
  if (from.origin === APP_ORIGIN && sender.frameId === 0 && (message as { type?: unknown } | null)?.type === "meet-names") return reply(meetNames());
  // From notice.ts, there too.
  if (from.origin === APP_ORIGIN && sender.frameId === 0) {
    const request = message as NoticeRequest | null;
    if (request?.type === "notice-on") return reply(isOn("notice"));
    if (request?.type === "notice") return reply(postNotice(request));
  }
  return false;
});

// An update forgets the scripts that were registered; a permission can be
// given and taken in the browser's own settings.
chrome.runtime.onInstalled.addListener(() => void follow("names"));
chrome.permissions.onAdded.addListener(() => void follow("names"));
chrome.permissions.onRemoved.addListener(() => void follow("names"));
