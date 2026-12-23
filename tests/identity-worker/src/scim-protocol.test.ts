// keeper-teams KT-7: what both SCIM Workers read a request with.
import { readScimBody, readScimCaller, readScimPatch, readScimQuery, SCIM_BODY_MAX, scimBoolean, scimLeavesOut, scimValues } from "@saas/contracts/scim";

const query = (text: string) => readScimQuery(new URLSearchParams(text), ["userName", "externalId"]);

describe("contracts: scim", () => {
  it("reads one `eq` filter, and refuses any other rather than ignore it", () => {
    expect(query("")).toEqual({ startIndex: 1, count: 100, filter: null });
    expect(query(`filter=${encodeURIComponent('USERNAME Eq "a\\"b@c.d"')}`)?.filter).toEqual({ attribute: "userName", value: 'a"b@c.d' });
    for (const bad of ['userName sw "a"', 'userName eq "a" and active eq true', "userName eq 'a'", 'title eq "x"', "userName pr"]) expect(query(`filter=${encodeURIComponent(bad)}`)).toBeNull();
  });

  it("keeps a page within bounds", () => {
    expect(query("startIndex=0&count=5000")).toMatchObject({ startIndex: 1, count: 100 });
    expect(query("startIndex=-3&count=-1")).toMatchObject({ startIndex: 1, count: 0 });
    expect(query("startIndex=x&count=")).toMatchObject({ startIndex: 1, count: 100 });
  });

  it("reads a PATCH however a provider writes it", () => {
    expect(readScimPatch({ operations: [{ OP: "Replace", value: { active: false, "urn:ietf:params:scim:schemas:core:2.0:User:externalId": "x" } }] })).toEqual([
      { op: "replace", path: "active", value: false, only: null },
      { op: "replace", path: "externalid", value: "x", only: null },
    ]);
    expect(readScimPatch({ Operations: [{ op: "remove", path: 'members[value eq "usr_1"]' }] })).toEqual([{ op: "remove", path: "members", value: undefined, only: "usr_1" }]);
    for (const bad of [{}, { Operations: [] }, { Operations: [null] }, { Operations: [{ op: "move", path: "x" }] }, { Operations: [{ op: "remove" }] }, { Operations: [{ op: "add", value: "x" }] }, { Operations: [{ op: "add", path: 1 }] }]) expect(readScimPatch(bad)).toBeNull();
  });

  it("reads values and booleans, and nothing it would have to guess", () => {
    expect([true, "False", "TRUE", 0, 1, [{ value: "False" }], { Value: true }].map(scimBoolean)).toEqual([true, false, true, false, true, false, true]);
    for (const none of ["yes", 2, null, undefined, [], [true, true], {}, [[true]]]) expect(scimBoolean(none)).toBeNull();
    expect(scimValues([{ value: "a" }, "b", { Value: "a" }])).toEqual(["a", "b"]);
    expect(scimValues([{ value: "a" }, { display: "b" }])).toBeNull();
  });

  it("takes an object only, and not a huge one", async () => {
    const request = (text: string, length?: string) => ({ headers: { get: () => length ?? null }, text: async () => text });
    expect(await readScimBody(request('{"a":1}'))).toEqual({ a: 1 });
    for (const text of ["[]", "null", "{", '"a"']) expect(await readScimBody(request(text))).toBeNull();
    expect(await readScimBody(request("{}", String(SCIM_BODY_MAX + 1)))).toBeNull();
    expect(await readScimBody(request(`{"a":"${"x".repeat(SCIM_BODY_MAX)}"}`))).toBeNull();
  });

  it("knows the edge's request from any other", () => {
    const good: Record<string, string> = { "x-internal-caller": "api-edge", "x-actor-subject-type": "scim", "x-actor-subject-id": "scim_1", "x-scim-base": "https://a/scim/v2/org_1" };
    const read = (pathname: string, headers = good) => readScimCaller("Users", { pathname }, { get: (n) => headers[n] ?? null });
    expect(read("/scim/v2/org_1/Users/usr_1")).toEqual({ orgParam: "org_1", id: "usr_1", tokenId: "scim_1", base: "https://a/scim/v2/org_1" });
    expect(read("/scim/v2/org_1/Users")?.id).toBeNull();
    expect(read("/scim/v2/org_1/Groups")).toBeNull();
    expect(read("/scim/v2/org_1/Users", { ...good, "x-internal-caller": "pages-worker" })).toBeNull();
    expect(read("/scim/v2/org_1/Users", { ...good, "x-actor-subject-type": "user" })).toBeNull();
  });

  it("leaves out what a provider does not want", () => {
    const leaves = (text: string) => scimLeavesOut(new URLSearchParams(text), "members");
    expect([leaves(""), leaves("excludedAttributes=members"), leaves("attributes=displayName"), leaves("attributes=members.value")]).toEqual([false, true, true, false]);
  });
});
