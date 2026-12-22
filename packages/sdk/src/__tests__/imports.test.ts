import { describe, expect, it, vi } from "vitest";
import { Keeper } from "../index.js";

const ORG = "org_0123456789abcdef0123456789abcdef";
const IMP = "imp_0123456789abcdef0123456789abcdef";

function client(status: number, data: unknown) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ data, meta: { requestId: "req_1", cursor: null } }, { status }),
  );
  const keeper = new Keeper({
    baseUrl: "https://api.example.com",
    auth: { kind: "bearer", token: "sps_ses_test" },
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  return { keeper, fetch };
}

describe("client.imports (KR-4)", () => {
  it("uploads the zip raw with its source, parent and name, and no idempotency key", async () => {
    const { keeper, fetch } = client(202, { importJob: { id: IMP, state: "queued" } });
    const zip = new Uint8Array([0x50, 0x4b, 3, 4]);
    const res = await keeper.imports.create(ORG, zip, { source: "markdown", parentId: "pg_1", name: "My notes.zip" });
    expect(res.importJob.id).toBe(IMP);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`https://api.example.com/v1/organizations/${ORG}/imports?source=markdown&parentId=pg_1`);
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("content-type")).toBe("application/zip");
    expect(headers.get("content-length")).toBe("4");
    expect(headers.get("x-file-name")).toBe("My%20notes.zip");
    expect(headers.get("idempotency-key")).toBeNull();
  });

  it("lists, gets and cancels", async () => {
    const list = client(200, { importJobs: [] });
    await list.keeper.imports.list(ORG);
    expect(list.fetch.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/${ORG}/imports`);
    const get = client(200, { importJob: { id: IMP } });
    await get.keeper.imports.get(ORG, IMP);
    expect(get.fetch.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/${ORG}/imports/${IMP}`);
    const cancel = client(200, { importJob: { id: IMP, state: "canceled" } });
    await cancel.keeper.imports.cancel(ORG, IMP);
    expect(cancel.fetch.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/${ORG}/imports/${IMP}/cancel`);
    expect(cancel.fetch.mock.calls[0]![1].method).toBe("POST");
  });
});

describe("client.pages.exportPage (KR-6)", () => {
  it("asks for the format and subtree and returns the file with its name", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response("---\ntitle: x\n---\n", {
        status: 200,
        headers: { "content-type": "text/markdown", "content-disposition": "attachment; filename=\"Caf_.md\"; filename*=UTF-8''Caf%C3%A9.md" },
      }),
    );
    const keeper = new Keeper({ baseUrl: "https://api.example.com", auth: { kind: "bearer", token: "t" }, fetch: fetch as unknown as typeof globalThis.fetch });
    const out = await keeper.pages.exportPage(ORG, "pg_1", { format: "markdown", subtree: true });
    expect(fetch.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/${ORG}/pages/pg_1/export?format=markdown&subtree=1`);
    expect(out.fileName).toBe("Café.md");
    expect(await out.blob.text()).toContain("title: x");
  });
});
