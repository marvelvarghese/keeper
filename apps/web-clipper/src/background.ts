// The background worker: keeps the session, and is the only part that calls
// the API with it. It may be stopped between any two messages, so what it
// must remember is in storage.

import { CLIPPER_CONNECT_PATH, isClipperNonce } from "@saas/contracts/clipper";
import type { ListOrganizationsResponse } from "@saas/contracts/membership";
import type { PublicPage } from "@saas/contracts/pages";
import { API_ORIGIN, APP_ORIGIN } from "./config.js";
import { clipMarkdown } from "./clip.js";
import type { ConnectRequest, Place, PopupRequest, Reply, Saved, State } from "./messages.js";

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

async function api<T>(method: string, path: string, init: { body?: unknown; key?: string } = {}): Promise<T> {
  const { token } = await read();
  if (!token) throw new Told("Connect the clipper to Memorize first.", 401, true);
  let res: Response;
  try {
    res = await fetch(`${API_ORIGIN}${path}`, {
      method,
      credentials: "omit",
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...(init.key ? { "idempotency-key": init.key } : {}),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new Told("Memorize can't be reached. Check your connection and try again.");
  }
  if (res.status === 401) {
    // Only this token: a new one may have been stored meanwhile.
    if ((await read()).token === token) await chrome.storage.local.remove("token");
    throw new Told("The clipper was disconnected. Connect it again.", 401, true);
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
  await chrome.storage.local.clear();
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
  for (const share of [1, 0.5, 0.2]) {
    const { markdown, cut } = clipMarkdown(r.url, r.body, share);
    try {
      const { page } = await api<{ page: PublicPage }>("POST", `/v1/organizations/${encodeURIComponent(r.orgId)}/pages`, {
        body: { title: r.title.trim().slice(0, 500), parentId: r.place.id, content: { markdown } },
        key: `${r.key}-${share}`,
      });
      const stored = await read();
      await write({ orgId: r.orgId, places: { ...stored.places, [r.orgId]: r.place } });
      return { url: `${APP_ORIGIN}/w/${encodeURIComponent(slug)}/p/${page.id}`, cut };
    } catch (err) {
      if (err instanceof Told && (err.status === 403 || err.status === 404)) throw new Told(`You can't add pages to ${r.place.title}. Pick another place.`);
      if (!(err instanceof Told) || (err.status !== 422 && err.status !== 413)) throw err;
    }
  }
  throw new Told("Memorize couldn't take this page. Try saving a selection.");
}

function fromPopup(r: PopupRequest): Promise<unknown> {
  switch (r.type) {
    case "state":
      return state();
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
  await write({ token: r.token });
  // Used once.
  await chrome.storage.local.remove("pending");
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
  return false;
});
