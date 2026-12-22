import { describe, expect, it, vi } from "vitest";
import { Keeper } from "../index.js";

const ORG = "org_0123456789abcdef0123456789abcdef";
const TEAM = "prj_0123456789abcdef0123456789abcdef";

describe("client.teamspaces (KT-2)", () => {
  it("calls each route with its method and body", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ data: { teamspaces: [], teamspace: { id: TEAM } }, meta: { requestId: "req_1", cursor: null } }),
    );
    const keeper = new Keeper({ baseUrl: "https://api.example.com", auth: { kind: "bearer", token: "t" }, fetch: fetch as unknown as typeof globalThis.fetch });
    await keeper.teamspaces.list(ORG, { all: true });
    await keeper.teamspaces.create(ORG, { name: "Design", access: "closed" });
    await keeper.teamspaces.update(ORG, TEAM, { name: "Design team" });
    await keeper.teamspaces.archive(ORG, TEAM);
    await keeper.teamspaces.unarchive(ORG, TEAM);
    await keeper.teamspaces.join(ORG, TEAM);
    await keeper.pages.list(ORG, { parent: "root", teamspace: TEAM });
    const base = `https://api.example.com/v1/organizations/${ORG}`;
    expect(fetch.mock.calls.map(([url, init]) => `${init.method} ${url.replace(base, "")}`)).toEqual([
      "GET /teamspaces?all=1", "POST /teamspaces", `PATCH /teamspaces/${TEAM}`, `POST /teamspaces/${TEAM}/archive`,
      `POST /teamspaces/${TEAM}/unarchive`, `POST /teamspaces/${TEAM}/join`, `GET /pages?parent=root&teamspace=${TEAM}`,
    ]);
    expect(JSON.parse(String(fetch.mock.calls[1]![1].body))).toEqual({ name: "Design", access: "closed" });
  });
});
