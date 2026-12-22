import { OEMBED_MAX_BYTES, oembedDetails } from "@pages-worker/handlers/embeds";
import { VIEWER, createWorld, type World } from "./harness";

// keeper-blocks KB-5: GET …/embeds/resolve. Only fixed oEmbed endpoints are
// fetched, never a host from the request; the provider's html never leaves.

let world: World;
let calls: Array<{ url: string; init?: RequestInit }>;

function fakeFetch(respond: (url: string) => Response | Promise<Response>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, ...(init ? { init } : {}) });
    return respond(url);
  }) as typeof fetch;
}

beforeEach(() => {
  world = createWorld();
  calls = [];
});
afterEach(() => world.close());

function resolve(url: string, actor = VIEWER) {
  return world.call("GET", `/embeds/resolve?url=${encodeURIComponent(url)}`, { actor });
}

describe("embed resolve (KB-5)", () => {
  it("answers the frame URL from the allow-list and the provider's title, never its html", async () => {
    world.env.EMBED_FETCH = fakeFetch(() =>
      Response.json({ title: "A talk", width: 480, height: 270, html: '<iframe src="https://evil.test/"></iframe>' }),
    );
    const res = await resolve("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      provider: "youtube",
      providerName: "YouTube",
      embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
      title: "A talk",
      height: 405,
    });
    expect(JSON.stringify(res.body)).not.toContain("evil.test");
    // The one fetch went to YouTube's fixed endpoint, with the link as a parameter, following no redirect.
    expect(calls).toHaveLength(1);
    const called = new URL(calls[0]!.url);
    expect(called.origin + called.pathname).toBe("https://www.youtube.com/oembed");
    expect(called.searchParams.get("url")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(calls[0]!.init?.redirect).toBe("manual");
    expect(calls[0]!.init?.signal).toBeDefined();
  });

  it("refuses a link off the allow-list with 422 not_embeddable and fetches nothing", async () => {
    world.env.EMBED_FETCH = fakeFetch(() => new Response("{}"));
    const res = await resolve("https://evil.test/watch?v=dQw4w9WgXcQ");
    expect(res.status).toBe(422);
    expect(res.body.error?.code).toBe("not_embeddable");
    expect(calls).toHaveLength(0);
  });

  it("a provider without oEmbed, or one that fails, still resolves from the table", async () => {
    world.env.EMBED_FETCH = fakeFetch(() => new Response("nope", { status: 500 }));
    const gist = await resolve("https://gist.github.com/someone/0123456789abcdef");
    expect(gist.body.data).toMatchObject({ provider: "gist", title: "", height: 320 });
    expect(calls).toHaveLength(0);
    const vimeo = await resolve("https://vimeo.com/76979871");
    expect(vimeo.body.data).toMatchObject({ provider: "vimeo", title: "", height: 360 });
  });

  it("reads at most 64 KB and gives up on a redirect", async () => {
    const big = fakeFetch(() => new Response(JSON.stringify({ title: "x".repeat(OEMBED_MAX_BYTES) })));
    expect(await oembedDetails("youtube", "https://youtu.be/dQw4w9WgXcQ", big)).toEqual({ title: "", height: null });
    const moved = fakeFetch(() => new Response(null, { status: 302, headers: { location: "https://evil.test/" } }));
    expect(await oembedDetails("youtube", "https://youtu.be/dQw4w9WgXcQ", moved)).toEqual({ title: "", height: null });
    const hung = (async (_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch;
    const started = Date.now();
    expect(await oembedDetails("youtube", "https://youtu.be/dQw4w9WgXcQ", hung)).toEqual({ title: "", height: null });
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it("needs a member of the workspace", async () => {
    const res = await world.call("GET", `/embeds/resolve?url=${encodeURIComponent("https://youtu.be/dQw4w9WgXcQ")}`, {
      actor: { subjectId: "usr_00000000000000000000000000000005", subjectType: "user" },
    });
    expect(res.status).toBe(404);
  });
});
