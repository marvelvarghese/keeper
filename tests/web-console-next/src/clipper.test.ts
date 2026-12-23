import { safeRedirectTarget } from "@web-console-next/lib/redirect";
import { clipperNonce, connectClipper, findClipper } from "@web-console-next/lib/clipper";
import { isClipperMessage } from "@saas/contracts/clipper";

const NONCE = "n".repeat(32);
const ORIGIN = "https://app.test";

/** A window: what is posted to it is heard on it, as a browser does. */
function page(extension?: (data: { type: string; nonce: string; token?: string }, reply: (data: unknown, from?: Partial<MessageEvent>) => void) => void) {
  const heard = new Set<(e: MessageEvent) => void>();
  const posted: Array<{ data: { type: string; nonce: string; token?: string }; to: string }> = [];
  const win = {
    location: { origin: ORIGIN },
    addEventListener: (_: string, f: (e: MessageEvent) => void) => void heard.add(f),
    removeEventListener: (_: string, f: (e: MessageEvent) => void) => void heard.delete(f),
    postMessage: (data: { type: string; nonce: string; token?: string }, to: string) => {
      posted.push({ data, to });
      extension?.(data, (answer, from = {}) => {
        for (const f of [...heard]) f({ data: answer, origin: ORIGIN, source: win, ...from } as unknown as MessageEvent);
      });
    },
  };
  return { win: win as unknown as Window, posted, heard };
}
function sessions() {
  const revoked: string[] = [];
  let made = 0;
  return {
    revoked,
    made: () => made,
    delegateSession: async (label: string) => ((made += 1), { token: "sps_ses_secret", session: { id: "ses_1", label } }),
    revokeDelegatedSession: async (id: string) => void revoked.push(id),
  };
}

test("a nonce is long enough to be one", () => {
  expect(clipperNonce(`?nonce=${NONCE}`)).toBe(NONCE);
  for (const bad of ["", "?nonce=", "?nonce=short", `?nonce=${"n".repeat(31)}`, `?nonce=${"<".repeat(32)}`]) expect(clipperNonce(bad)).toBeNull();
});

test("the extension is found by its answer with this nonce, from this window", async () => {
  expect(await findClipper(page((m, reply) => reply({ type: "keeper-clipper-ready", nonce: m.nonce })).win, NONCE, 50)).toBe(true);
  expect(await findClipper(page().win, NONCE, 50)).toBe(false);
  expect(await findClipper(page((_, reply) => reply({ type: "keeper-clipper-ready", nonce: "m".repeat(32) })).win, NONCE, 50)).toBe(false);
  for (const from of [{ origin: "https://evil.test" }, { source: {} as Window }]) {
    const { win, heard } = page((m, reply) => reply({ type: "keeper-clipper-ready", nonce: m.nonce }, from));
    expect(await findClipper(win, NONCE, 50)).toBe(false);
    expect(heard.size).toBe(0);
  }
});

test("the token is posted once, to this origin only, and kept when the extension says it has it", async () => {
  const s = sessions();
  const { win, posted } = page((m, reply) => m.type === "keeper-clipper" && reply({ type: "keeper-clipper-saved", nonce: m.nonce }));
  expect(await connectClipper(win, s, "Web clipper", NONCE, 50)).toBe(true);
  expect(posted).toEqual([{ data: { type: "keeper-clipper", nonce: NONCE, token: "sps_ses_secret" }, to: ORIGIN }]);
  expect(s.revoked).toEqual([]);
});

test("one the extension did not take is revoked", async () => {
  const s = sessions();
  expect(await connectClipper(page().win, s, "Web clipper", NONCE, 20)).toBe(false);
  expect([s.made(), s.revoked]).toEqual([1, ["ses_1"]]);
});

test("a token message needs a token", () => {
  const win = { location: { origin: ORIGIN } };
  const event = (data: unknown) => ({ data, origin: ORIGIN, source: win });
  expect(isClipperMessage(event({ type: "keeper-clipper", nonce: NONCE, token: "t" }), win, "keeper-clipper", NONCE)).toBe(true);
  for (const data of [null, "x", { type: "keeper-clipper", nonce: NONCE }, { type: "keeper-clipper", nonce: NONCE, token: "" }]) expect(isClipperMessage(event(data), win, "keeper-clipper", NONCE)).toBe(false);
});

it("signing in first comes back to the same connect, nonce and all", () => {
  const there = `/clipper/connect?nonce=${NONCE}`;
  expect(safeRedirectTarget(there)).toBe(there);
});
