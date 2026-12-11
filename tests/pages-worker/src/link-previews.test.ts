import { LINK_PREVIEW_MAX_BYTES } from "@pages-worker/link-preview";
import { createWorld, OUTSIDER, VIEWER, type World } from "./harness.js";

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

describe("POST /link-previews (KF-6)", () => {
  it("extracts og:title, og:description, og:site_name and falls back to <title>", async () => {
    world.env.PREVIEW_FETCH = async (input) => {
      const u = String(input);
      if (u.includes("og-page")) {
        return new Response(
          `<html><head>
            <meta property="og:title" content="Keeper &amp; Friends" />
            <meta content="Fast workspace" property="og:description" />
            <meta property="og:site_name" content="Keeper Docs" />
            <title>Fallback Title</title>
          </head><body></body></html>`,
          { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
        );
      }
      return new Response(
        `<html><head><title>Plain &lt;Title&gt;</title><meta name="description" content="Plain desc"></head></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    };

    const r1 = await world.call("POST", "/link-previews", {
      actor: VIEWER,
      body: { url: "https://example.com/og-page" },
    });
    expect(r1.status).toBe(200);
    expect(r1.body.data.preview).toEqual({
      url: "https://example.com/og-page",
      title: "Keeper & Friends",
      description: "Fast workspace",
      siteName: "Keeper Docs",
    });

    const r2 = await world.call("POST", "/link-previews", {
      actor: VIEWER,
      body: { url: "https://example.com/plain" },
    });
    expect(r2.status).toBe(200);
    expect(r2.body.data.preview).toEqual({
      url: "https://example.com/plain",
      title: "Plain <Title>",
      description: "Plain desc",
      siteName: null,
    });
  });

  it("refuses non-http schemes, IP literals, localhost, credentials and internal hosts with 422", async () => {
    let fetched = 0;
    world.env.PREVIEW_FETCH = async () => {
      fetched++;
      return new Response("<html><title>Bad</title></html>", {
        headers: { "content-type": "text/html" },
      });
    };

    const badUrls = [
      "file:///etc/passwd",
      "javascript:alert(1)",
      "ftp://example.com/file",
      "http://localhost/admin",
      "http://sub.localhost:8080/",
      "http://127.0.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/",
      "http://2130706433/",
      "http://user:pass@example.com/",
      "http://metadata.internal/",
      "http://intranet/",
    ];

    for (const url of badUrls) {
      const res = await world.call("POST", "/link-previews", { body: { url } });
      expect(res.status).toBe(422);
    }
    expect(fetched).toBe(0);
  });

  it("follows up to 3 redirects, stops on the 4th, and refuses redirects to forbidden hosts", async () => {
    let calls = 0;
    world.env.PREVIEW_FETCH = async (input) => {
      calls++;
      const u = new URL(String(input));
      if (u.pathname === "/loop") {
        return new Response(null, { status: 302, headers: { location: `https://example.com/loop?n=${calls}` } });
      }
      if (u.pathname === "/to-local") {
        return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } });
      }
      if (u.pathname === "/hop1") {
        return new Response(null, { status: 301, headers: { location: "https://example.com/hop2" } });
      }
      if (u.pathname === "/hop2") {
        return new Response(null, { status: 302, headers: { location: "https://example.com/hop3" } });
      }
      if (u.pathname === "/hop3") {
        return new Response(null, { status: 302, headers: { location: "https://example.com/final" } });
      }
      return new Response("<title>Landed</title>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    };

    // Exactly 3 redirects succeeds
    calls = 0;
    const ok = await world.call("POST", "/link-previews", { body: { url: "https://example.com/hop1" } });
    expect(ok.status).toBe(200);
    expect(ok.body.data.preview.title).toBe("Landed");
    expect(calls).toBe(4);

    // > 3 redirects stops and returns fallback
    calls = 0;
    const tooMany = await world.call("POST", "/link-previews", { body: { url: "https://example.com/loop" } });
    expect(tooMany.status).toBe(200);
    expect(tooMany.body.data.preview.title).toBeNull();
    expect(calls).toBe(4);

    // Redirect to IP literal stops without fetching 127.0.0.1
    calls = 0;
    const ssrf = await world.call("POST", "/link-previews", { body: { url: "https://example.com/to-local" } });
    expect(ssrf.status).toBe(200);
    expect(ssrf.body.data.preview.title).toBeNull();
    expect(calls).toBe(1);
  });

  it("aborts after timeout and caps body reads at 256 KB", async () => {
    // Timeout test (short timeout via env override)
    world.env.PREVIEW_TIMEOUT_MS = 40;
    world.env.PREVIEW_FETCH = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });

    const timedOut = await world.call("POST", "/link-previews", {
      body: { url: "https://example.com/slow" },
    });
    expect(timedOut.status).toBe(200);
    expect(timedOut.body.data.preview.title).toBeNull();

    // 256 KB cap test: stream > 512 KB with <title> AFTER the 256 KB boundary
    world.env.PREVIEW_TIMEOUT_MS = 5000;
    let chunksSent = 0;
    world.env.PREVIEW_FETCH = async () => {
      const chunk = new TextEncoder().encode("a".repeat(32 * 1024));
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksSent++;
          if (chunksSent <= 16) {
            controller.enqueue(chunk);
          } else {
            controller.enqueue(new TextEncoder().encode("<title>Too Late</title>"));
            controller.close();
          }
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    };

    const capped = await world.call("POST", "/link-previews", {
      body: { url: "https://example.com/huge" },
    });
    expect(capped.status).toBe(200);
    expect(capped.body.data.preview.title).toBeNull();
    // Stopped right at 256 KB (8 * 32 KB), never drained all 16 chunks
    expect(chunksSent).toBeLessThanOrEqual(LINK_PREVIEW_MAX_BYTES / (32 * 1024) + 1);
  });

  it("denies outsiders with 404 and ignores non-HTML responses", async () => {
    world.env.PREVIEW_FETCH = async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    const denied = await world.call("POST", "/link-previews", {
      actor: OUTSIDER,
      body: { url: "https://example.com/api" },
    });
    expect(denied.status).toBe(404);

    const nonHtml = await world.call("POST", "/link-previews", {
      body: { url: "https://example.com/api" },
    });
    expect(nonHtml.status).toBe(200);
    expect(nonHtml.body.data.preview.title).toBeNull();
  });
});
